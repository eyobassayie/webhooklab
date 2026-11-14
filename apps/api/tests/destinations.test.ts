import { Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { pino } from "pino";
import { prisma } from "@webhooklab/db";
import { decryptSecret } from "@webhooklab/security";
import { env } from "../src/env";
import { redactOptions } from "../src/logger";
import { api, expectError, registerUser, scoped, type RegisteredUser } from "./helpers";

// Public IP literals: no real DNS needed, so these tests are deterministic offline.
const PUBLIC_URL = "https://93.184.215.14/webhooks";
const OTHER_PUBLIC_URL = "https://8.8.8.8/hooks?v=2";

async function createDestination(user: RegisteredUser, body: Record<string, unknown> = {}) {
  const res = await api()
    .post("/api/v1/destinations")
    .set(scoped(user))
    .send({ name: "Orders service", url: PUBLIC_URL, ...body });
  expect(res.status).toBe(201);
  return res.body.data as { id: string; secret: string; url: string; name: string; active: boolean };
}

const storedSecret = async (id: string) => {
  const row = await prisma.destination.findUniqueOrThrow({ where: { id } });
  return { encrypted: row.secretEncrypted, plaintext: decryptSecret(row.secretEncrypted, env.ENCRYPTION_KEY) };
};

const noSecrets = (body: unknown) => {
  const text = JSON.stringify(body);
  expect(text).not.toMatch(/"secret"/);
  expect(text).not.toMatch(/secretEncrypted/);
};

describe("/api/v1/destinations", () => {
  it("creates with a generated secret shown once, stored encrypted, never returned again", async () => {
    const a = await registerUser("dst-create");
    const created = await createDestination(a);

    expect(created).toMatchObject({ name: "Orders service", url: PUBLIC_URL, active: true });
    expect(created.secret).toMatch(/^whsec_[0-9a-f]{64}$/);
    expect(created).not.toHaveProperty("secretEncrypted");

    const stored = await storedSecret(created.id);
    expect(stored.encrypted).not.toContain(created.secret);
    expect(stored.encrypted.split(":")).toHaveLength(3);
    expect(stored.plaintext).toBe(created.secret);

    const get = await api().get(`/api/v1/destinations/${created.id}`).set(scoped(a));
    expect(get.status).toBe(200);
    expect(get.body.data).toMatchObject({ id: created.id, url: PUBLIC_URL });
    noSecrets(get.body);

    const list = await api().get("/api/v1/destinations").set(scoped(a));
    expect(list.body.data).toHaveLength(1);
    noSecrets(list.body);
  });

  it("accepts a caller-provided secret and lists newest first", async () => {
    const a = await registerUser("dst-own-secret");
    const first = await createDestination(a, { name: "First" });
    const second = await createDestination(a, { name: "Second", secret: "my-own-signing-secret-123", active: false });

    expect(second.secret).toBe("my-own-signing-secret-123");
    expect(second.active).toBe(false);
    expect((await storedSecret(second.id)).plaintext).toBe("my-own-signing-secret-123");

    const list = await api().get("/api/v1/destinations").set(scoped(a));
    expect(list.body.data.map((d: { id: string }) => d.id)).toEqual([second.id, first.id]);
  });

  it.each([
    ["http://127.0.0.1:8080/hook", "SSRF_BLOCKED"],
    ["http://localhost/hook", "SSRF_BLOCKED"],
    ["http://169.254.169.254/latest/meta-data/", "SSRF_BLOCKED"],
    ["http://10.0.0.1/", "SSRF_BLOCKED"],
    ["http://[::ffff:127.0.0.1]/", "SSRF_BLOCKED"],
    ["http://2130706433/", "SSRF_BLOCKED"],
    ["ftp://example.com/", "VALIDATION_ERROR"],
    ["file:///etc/passwd", "VALIDATION_ERROR"],
    ["http://user:pass@93.184.215.14/", "VALIDATION_ERROR"],
    ["not a url", "VALIDATION_ERROR"],
  ])("rejects creating a destination at %s (%s)", async (url, code) => {
    const a = await registerUser("dst-ssrf");
    const res = await api().post("/api/v1/destinations").set(scoped(a)).send({ name: "bad", url });
    expectError(res, 400, code);
    expect(await prisma.destination.count({ where: { workspaceId: a.workspace.id } })).toBe(0);
  });

  it("updates name/active/url, and re-runs SSRF validation on url changes", async () => {
    const a = await registerUser("dst-update");
    const d = await createDestination(a);
    const before = await storedSecret(d.id);

    const ok = await api()
      .patch(`/api/v1/destinations/${d.id}`)
      .set(scoped(a))
      .send({ name: "Renamed", active: false, url: OTHER_PUBLIC_URL });
    expect(ok.status).toBe(200);
    expect(ok.body.data).toMatchObject({ name: "Renamed", active: false, url: OTHER_PUBLIC_URL });
    noSecrets(ok.body);

    for (const url of ["http://169.254.169.254/latest/meta-data/", "http://192.168.1.1/", "http://[::1]/"]) {
      const blocked = await api().patch(`/api/v1/destinations/${d.id}`).set(scoped(a)).send({ url });
      expectError(blocked, 400, "SSRF_BLOCKED");
    }

    const after = await prisma.destination.findUniqueOrThrow({ where: { id: d.id } });
    expect(after.url).toBe(OTHER_PUBLIC_URL); // blocked updates changed nothing
    expect(after.secretEncrypted).toBe(before.encrypted); // PATCH never touches the secret

    expectError(await api().patch(`/api/v1/destinations/${d.id}`).set(scoped(a)).send({}), 400, "VALIDATION_ERROR");
  });

  it("rotate-secret replaces the stored secret and returns the new one once", async () => {
    const a = await registerUser("dst-rotate");
    const d = await createDestination(a);
    const before = await storedSecret(d.id);

    const rotated = await api().post(`/api/v1/destinations/${d.id}/rotate-secret`).set(scoped(a));
    expect(rotated.status).toBe(200);
    const newSecret: string = rotated.body.data.secret;
    expect(newSecret).toMatch(/^whsec_[0-9a-f]{64}$/);
    expect(newSecret).not.toBe(d.secret);

    const after = await storedSecret(d.id);
    expect(after.plaintext).toBe(newSecret);
    expect(after.plaintext).not.toBe(d.secret);
    expect(after.encrypted).not.toBe(before.encrypted);

    noSecrets((await api().get(`/api/v1/destinations/${d.id}`).set(scoped(a))).body);
  });

  it("deletes a destination", async () => {
    const a = await registerUser("dst-delete");
    const d = await createDestination(a);
    expect((await api().delete(`/api/v1/destinations/${d.id}`).set(scoped(a))).status).toBe(204);
    expectError(await api().get(`/api/v1/destinations/${d.id}`).set(scoped(a)), 404, "NOT_FOUND");
    expectError(await api().get("/api/v1/destinations/not-a-uuid").set(scoped(a)), 404, "NOT_FOUND");
  });

  it("isolates destinations across tenants", async () => {
    const a = await registerUser("dst-tenant-a");
    const b = await registerUser("dst-tenant-b");
    const d = await createDestination(b, { name: "B's destination" });
    const bSecret = await storedSecret(d.id);

    const asA = scoped(a);
    expectError(await api().get(`/api/v1/destinations/${d.id}`).set(asA), 404, "NOT_FOUND");
    expectError(await api().patch(`/api/v1/destinations/${d.id}`).set(asA).send({ name: "pwned" }), 404, "NOT_FOUND");
    // A foreign id gets 404 even with a blocked URL: no SSRF details about B's resources.
    expectError(
      await api().patch(`/api/v1/destinations/${d.id}`).set(asA).send({ url: "http://127.0.0.1/" }),
      404,
      "NOT_FOUND",
    );
    expectError(await api().post(`/api/v1/destinations/${d.id}/rotate-secret`).set(asA), 404, "NOT_FOUND");
    expectError(await api().delete(`/api/v1/destinations/${d.id}`).set(asA), 404, "NOT_FOUND");
    expect((await api().get("/api/v1/destinations").set(asA)).body.data).toEqual([]);
    expectError(await api().get("/api/v1/destinations").set(scoped(a, b.workspace.id)), 404, "NOT_FOUND");

    const untouched = await prisma.destination.findUniqueOrThrow({ where: { id: d.id } });
    expect(untouched.name).toBe("B's destination");
    expect(untouched.secretEncrypted).toBe(bSecret.encrypted);
  });
});

describe("log redaction", () => {
  it("redacts secret and secretEncrypted at any common depth", () => {
    const lines: string[] = [];
    const sink = new Writable({
      write(chunk, _enc, cb) {
        lines.push(String(chunk));
        cb();
      },
    });
    const log = pino({ redact: redactOptions }, sink);

    log.info({ secret: "s1", secretEncrypted: "e1" }, "top");
    log.info({ destination: { secret: "s2", secretEncrypted: "e2" } }, "nested");
    log.info({ data: { destination: { secret: "s3", secretEncrypted: "e3" } } }, "deeper");

    const out = lines.join("");
    for (const value of ["s1", "e1", "s2", "e2", "s3", "e3"]) expect(out).not.toContain(`"${value}"`);
    expect(out.match(/\[REDACTED\]/g)).toHaveLength(6);
  });
});
