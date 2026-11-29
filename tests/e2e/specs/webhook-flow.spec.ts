import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { startReceiver, verifySignature } from "../support/receiver";

const PASSWORD = "correct-horse-battery-staple";

async function register(page: Page) {
  const email = `e2e-${randomUUID().slice(0, 8)}@example.com`;
  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/);
  await page.getByRole("link", { name: "Create one" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/$/);
  return email;
}

const liveIndicator = (page: Page) => page.getByTestId("live-indicator");
const nav = (page: Page, name: string) => page.locator("aside").getByRole("link", { name, exact: true }).click();

test("capture → live inspect → destination → replay → signed delivery", async ({ page, request }) => {
  const receiver = await startReceiver(200);
  try {
    // ── Register: a personal workspace is created automatically and the socket joins its room.
    const email = await register(page);
    await expect(page.locator("aside")).toContainText(`${email.split("@")[0]}'s Workspace`);
    await expect(liveIndicator(page)).toHaveAttribute("data-status", "live");
    await expect(page.getByTestId("stat-Total events")).toHaveText("0");

    // ── Create an endpoint and read its public ingestion URL.
    await nav(page, "Endpoints");
    await expect(page.getByText("No endpoints yet")).toBeVisible();
    await page.getByRole("button", { name: "New endpoint" }).first().click(); // header button (the empty state has one too)
    await page.getByLabel("Name").fill("Checkout service");
    await page.getByRole("button", { name: "Create endpoint" }).click();
    const row = page.getByTestId("endpoint-row").filter({ hasText: "Checkout service" });
    await expect(row).toBeVisible();
    const ingestUrl = (await row.locator(".font-mono").first().textContent())!.trim();
    expect(ingestUrl).toMatch(/\/in\/wh_[0-9a-f]{24}$/);

    // ── Open the inspector, then send a webhook from outside the browser: it must appear live.
    await nav(page, "Events");
    await expect(page.getByText("No events captured yet")).toBeVisible();
    const marker = randomUUID();
    const payload = `{"type":"order.paid","marker":"${marker}",  "amount": 4200}`; // odd spacing: bytes must survive verbatim
    const ingest = await request.post(`${ingestUrl}?source=e2e`, {
      headers: { "content-type": "application/json", "x-e2e-run": marker },
      data: payload,
    });
    expect(ingest.status()).toBe(202);
    const eventId = ((await ingest.json()) as { data: { id: string } }).data.id;

    const eventRow = page.getByTestId("event-list").getByRole("button").filter({ hasText: "Checkout service" });
    await expect(eventRow).toHaveCount(1); // pushed over Socket.IO; no reload
    await eventRow.click();
    await expect(page.getByText(eventId).first()).toBeVisible();
    await expect(page.locator("pre").filter({ hasText: marker })).toBeVisible();
    await page.getByRole("tab", { name: /Raw body/ }).click();
    await expect(page.locator("pre").filter({ hasText: payload })).toBeVisible();
    await page.getByRole("tab", { name: /Headers/ }).click();
    await expect(page.getByRole("cell", { name: "x-e2e-run" })).toBeVisible();
    await page.getByRole("tab", { name: /Query params/ }).click();
    await expect(page.getByRole("cell", { name: "source" })).toBeVisible();

    // ── Create a destination; its signing secret is revealed exactly once.
    await nav(page, "Destinations");
    await page.getByLabel("Name").fill("Local receiver");
    await page.getByLabel("URL").fill(receiver.url);
    await page.getByRole("button", { name: "Create", exact: true }).click();
    const secret = (await page.getByTestId("revealed-secret").textContent())!.trim();
    expect(secret).toMatch(/^whsec_[0-9a-f]{64}$/);
    await expect(page.getByRole("button", { name: "Done" })).toBeDisabled();
    await page.getByLabel("I've stored this secret somewhere safe").check();
    await page.getByRole("button", { name: "Done" }).click();
    await expect(page.getByTestId("destination-row").filter({ hasText: "Local receiver" })).toBeVisible();

    // ── Replay the captured event to that destination.
    await page.goto(`/events?event=${eventId}`);
    await page.getByRole("button", { name: "Replay event" }).click();
    const dialog = page.getByRole("dialog", { name: "Replay event" });
    await dialog.getByLabel("Send to").selectOption({ label: `Local receiver: ${receiver.url}` });
    await dialog.getByRole("button", { name: "Replay" }).click();
    await expect(page.getByText("Replay queued to 1 destination")).toBeVisible();
    await page.getByRole("link", { name: "View", exact: true }).click();

    // ── Inspect the delivery: it settles live, with one 200 attempt in the timeline.
    await expect(page).toHaveURL(/\/deliveries\?delivery=/);
    await expect(page.getByTestId("delivery-status")).toHaveAttribute("data-status", "SUCCEEDED");
    const attempt = page.getByTestId("attempt-timeline").locator("li").first();
    await expect(attempt).toContainText("Attempt #1");
    await expect(attempt).toContainText("200");
    await expect(attempt).toContainText('"received"');
    await expect(page.getByTestId("delivery-list").locator("li")).toHaveCount(1);

    // ── The consumer got the exact original bytes, signed with the revealed secret.
    expect(receiver.requests).toHaveLength(1);
    const delivered = receiver.requests[0]!;
    expect(delivered.body.toString()).toBe(payload);
    expect(delivered.headers["x-webhooklab-event"]).toBe(eventId);
    expect(verifySignature(delivered, secret)).toBe(true);
    expect(verifySignature(delivered, `whsec_${"0".repeat(64)}`)).toBe(false);

    // ── And the overview counts reflect it.
    await nav(page, "Overview");
    await expect(page.getByTestId("stat-Total events")).toHaveText("1");
    await expect(page.getByTestId("stat-Succeeded")).toHaveText("1");
  } finally {
    await receiver.close();
  }
});

test("destinations pointing at cloud metadata are refused (SSRF)", async ({ page }) => {
  await register(page);
  await nav(page, "Destinations");
  await page.getByLabel("Name").fill("Metadata");
  await page.getByLabel("URL").fill("http://169.254.169.254/latest/meta-data/");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page.getByTestId("ssrf-error")).toContainText("Blocked for security");
  await expect(page.getByTestId("ssrf-error")).toContainText("169.254.0.0/16");
  await expect(page.getByTestId("destination-row")).toHaveCount(0);
});

test("protected pages need a session; sign out ends it", async ({ page }) => {
  await page.goto("/deliveries");
  await expect(page).toHaveURL(/\/login$/);
  const email = await register(page);
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.goto("/events");
  await expect(page).toHaveURL(/\/login$/);

  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("wrong-password-123");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(liveIndicator(page)).toHaveAttribute("data-status", "live");
});
