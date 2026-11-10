import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../src/app";
import { createEndpoint, expectError, registerUser } from "./helpers";

describe("rate limiting", () => {
  // Fresh Redis key namespace per run so counters never leak between runs.
  const limited = createApp({
    rateLimit: { ingestPerMinute: 3, authPerMinute: 3, prefix: `rl-test-${randomUUID()}` },
  });

  it("returns 429 with the error envelope on ingestion, per endpoint", async () => {
    const a = await registerUser("rl-ingest");
    const ep = await createEndpoint(a);
    const other = await createEndpoint(a);

    for (let i = 0; i < 3; i++) {
      await request(limited).post(`/in/${ep.publicId}`).send("x").expect(202);
    }
    const res = await request(limited).post(`/in/${ep.publicId}`).send("x");
    expectError(res, 429, "RATE_LIMITED");
    expect(res.headers.ratelimit).toEqual(expect.any(String));

    // A different endpoint has its own budget.
    await request(limited).post(`/in/${other.publicId}`).send("x").expect(202);
  });

  it("returns 429 on auth endpoints", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) {
      const res = await request(limited).post("/api/v1/auth/login").send({ email: "nobody@test.webhooklab.dev", password: "x" });
      statuses.push(res.status);
      if (res.status === 429) expectError(res, 429, "RATE_LIMITED");
    }
    expect(statuses).toEqual([401, 401, 401, 429]);
  });
});

describe("CORS", () => {
  it("allows the app origin with credentials on API routes", async () => {
    const res = await request(createApp())
      .options("/api/v1/auth/me")
      .set("Origin", "http://localhost:5173")
      .set("Access-Control-Request-Method", "GET");
    expect(res.status).toBe(204);
    expect(res.headers["access-control-allow-origin"]).toBe("http://localhost:5173");
    expect(res.headers["access-control-allow-credentials"]).toBe("true");
  });

  it("does not allow other origins", async () => {
    const res = await request(createApp()).get("/health").set("Origin", "https://evil.example");
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
  });
});
