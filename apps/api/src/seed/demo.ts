/**
 * Idempotent demo data (run with `pnpm db:seed`).
 *
 * Creates (or refreshes) a demo user, workspace, endpoints, a destination, and a
 * couple of days of captured events with delivery history. Re-running keeps the
 * user, workspace, endpoint URLs and destination secret stable and replaces the
 * sample events, so the result is always the same shape.
 */
import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { prisma, type DeliveryStatus, type Prisma } from "@webhooklab/db";
import { encryptSecret, generateSigningSecret } from "@webhooklab/security";
import { generatePublicId } from "../lib/ids";

export const DEMO_EMAIL = "demo@webhooklab.dev";
export const DEMO_PASSWORD = "webhooklab-demo";
const WORKSPACE_NAME = "Demo Workspace";
const HOUR = 60 * 60 * 1000;

interface SampleEvent {
  endpoint: "stripe" | "github" | "forms";
  hoursAgo: number;
  method: string;
  contentType: string | null;
  headers: Record<string, string>;
  query?: Record<string, string>;
  body: string;
  /** Outcome of the delivery to the demo destination, with each attempt's HTTP status (null = network error). */
  delivery?: { status: DeliveryStatus; attempts: (number | null)[] };
}

const json = (v: unknown) => JSON.stringify(v, null, 2);

const SAMPLES: SampleEvent[] = [
  {
    endpoint: "stripe",
    hoursAgo: 0.2,
    method: "POST",
    contentType: "application/json",
    headers: { "user-agent": "Stripe/1.0 (+https://stripe.com/docs/webhooks)", "stripe-signature": "t=1764417600,v1=5257a869e7ecebeda32affa62cdca3fa51cad7e77a0e56ff536d0ce8e108d8bd" },
    body: json({ id: "evt_1Q2w3E4r5T6y", type: "payment_intent.succeeded", data: { object: { id: "pi_3Q2w3E", amount: 4200, currency: "usd", status: "succeeded" } } }),
    delivery: { status: "SUCCEEDED", attempts: [200] },
  },
  {
    endpoint: "stripe",
    hoursAgo: 3,
    method: "POST",
    contentType: "application/json",
    headers: { "user-agent": "Stripe/1.0 (+https://stripe.com/docs/webhooks)" },
    body: json({ id: "evt_9Z8x7C6v", type: "invoice.payment_failed", data: { object: { id: "in_1Abc", amount_due: 1999, attempt_count: 2 } } }),
    delivery: { status: "FAILED", attempts: [503, 502, null, 500, 503] },
  },
  {
    endpoint: "github",
    hoursAgo: 5,
    method: "POST",
    contentType: "application/json",
    headers: { "user-agent": "GitHub-Hookshot/7f3e2a1", "x-github-event": "push", "x-github-delivery": randomUUID() },
    body: json({ ref: "refs/heads/main", before: "a1b2c3d", after: "e4f5a6b", repository: { full_name: "acme/api" }, pusher: { name: "octocat" }, commits: [{ id: "e4f5a6b", message: "Fix retry jitter" }] }),
    delivery: { status: "SUCCEEDED", attempts: [500, 200] },
  },
  {
    endpoint: "github",
    hoursAgo: 20,
    method: "POST",
    contentType: "application/json",
    headers: { "user-agent": "GitHub-Hookshot/7f3e2a1", "x-github-event": "pull_request" },
    body: json({ action: "opened", number: 42, pull_request: { title: "Add retention job", user: { login: "octocat" } } }),
    delivery: { status: "CANCELLED", attempts: [] },
  },
  {
    endpoint: "forms",
    hoursAgo: 26,
    method: "POST",
    contentType: "application/x-www-form-urlencoded",
    headers: { "user-agent": "Typeform-Webhooks/1.0" },
    query: { form: "signup" },
    body: "name=Ada+Lovelace&email=ada%40example.com&plan=pro",
    delivery: { status: "FAILED", attempts: [404] },
  },
  {
    endpoint: "forms",
    hoursAgo: 40,
    method: "GET",
    contentType: null,
    headers: { "user-agent": "curl/8.10.1" },
    query: { ping: "1", source: "uptime-check" },
    body: "",
  },
];

export interface SeedOptions {
  encryptionKey: string;
  apiUrl: string;
}

export interface SeedResult {
  userId: string;
  workspaceId: string;
  workspaceName: string;
  endpoints: { name: string; publicId: string }[];
  destinationUrl: string;
  /** Only set when the destination was created by this run. */
  newSecret?: string;
  events: number;
}

export async function seedDemo(env: SeedOptions): Promise<SeedResult> {
  const passwordHash = await bcrypt.hash(DEMO_PASSWORD, 10);
  const user = await prisma.user.upsert({
    where: { email: DEMO_EMAIL },
    update: { passwordHash },
    create: { email: DEMO_EMAIL, passwordHash },
  });

  const membership = await prisma.membership.findFirst({
    where: { userId: user.id, workspace: { name: WORKSPACE_NAME } },
    select: { workspaceId: true },
  });
  const workspaceId =
    membership?.workspaceId ??
    (
      await prisma.workspace.create({
        data: { name: WORKSPACE_NAME, memberships: { create: { userId: user.id, role: "OWNER" } } },
      })
    ).id;

  // Endpoints and the destination are found by name, so URLs and the signing secret survive re-runs.
  const endpointNames = { stripe: "Stripe (payments)", github: "GitHub (acme/api)", forms: "Signup form" } as const;
  const endpoints = {} as Record<keyof typeof endpointNames, { id: string; publicId: string }>;
  for (const [key, name] of Object.entries(endpointNames) as [keyof typeof endpointNames, string][]) {
    endpoints[key] =
      (await prisma.endpoint.findFirst({ where: { workspaceId, name }, select: { id: true, publicId: true } })) ??
      (await prisma.endpoint.create({ data: { workspaceId, name, publicId: generatePublicId() }, select: { id: true, publicId: true } }));
  }

  const destinationName = "Orders service (demo)";
  let destination = await prisma.destination.findFirst({ where: { workspaceId, name: destinationName } });
  let newSecret: string | undefined;
  if (!destination) {
    newSecret = generateSigningSecret();
    destination = await prisma.destination.create({
      data: { workspaceId, name: destinationName, url: "https://example.com/webhooks/orders", secretEncrypted: encryptSecret(newSecret, env.encryptionKey) },
    });
  }

  // Sample history is replaced wholesale (deliveries and attempts cascade).
  await prisma.incomingEvent.deleteMany({ where: { workspaceId } });
  const now = Date.now();
  for (const sample of SAMPLES) {
    const receivedAt = new Date(now - sample.hoursAgo * HOUR);
    const body = Buffer.from(sample.body);
    const headers: Prisma.InputJsonObject = {
      host: new URL(env.apiUrl).host,
      accept: "*/*",
      ...(sample.contentType ? { "content-type": sample.contentType } : {}),
      ...(body.length ? { "content-length": String(body.length) } : {}),
      ...sample.headers,
    };
    const event = await prisma.incomingEvent.create({
      data: {
        endpointId: endpoints[sample.endpoint].id,
        workspaceId,
        method: sample.method,
        headers,
        query: sample.query ?? {},
        rawBody: Uint8Array.from(body),
        contentType: sample.contentType,
        sourceIp: "203.0.113.24",
        receivedAt,
      },
    });
    if (!sample.delivery) continue;
    const { status, attempts } = sample.delivery;
    await prisma.delivery.create({
      data: {
        eventId: event.id,
        destinationId: destination.id,
        workspaceId,
        status,
        attemptCount: attempts.length,
        idempotencyKey: randomUUID(),
        createdAt: receivedAt,
        attempts: {
          create: attempts.map((code, i) => {
            const startedAt = new Date(receivedAt.getTime() + (i === 0 ? 500 : 5_000 * 2 ** i));
            const durationMs = code === null ? 5_000 : 80 + i * 37;
            return {
              attemptNumber: i + 1,
              startedAt,
              attemptedAt: startedAt,
              completedAt: new Date(startedAt.getTime() + durationMs),
              durationMs,
              responseStatus: code,
              errorMessage: code === null ? "Request timed out after 5000ms" : code >= 300 ? `HTTP ${code}` : null,
              responseHeaders: code === null ? undefined : { "content-type": "application/json" },
              responseBody: code === null ? null : code < 300 ? '{"received":true}' : '{"error":"upstream unavailable"}',
            };
          }),
        },
      },
    });
  }

  return {
    userId: user.id,
    workspaceId,
    workspaceName: WORKSPACE_NAME,
    endpoints: (Object.keys(endpointNames) as (keyof typeof endpointNames)[]).map((key) => ({
      name: endpointNames[key],
      publicId: endpoints[key].publicId,
    })),
    destinationUrl: destination.url,
    newSecret,
    events: SAMPLES.length,
  };
}
