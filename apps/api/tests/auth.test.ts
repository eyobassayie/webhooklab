import { describe, expect, it } from "vitest";
import request from "supertest";
import { prisma } from "@webhooklab/db";
import { PASSWORD, api, app, bearer, expectError, registerUser, testEmail } from "./helpers";

const cookieHeader = (res: request.Response): string[] => {
  const raw = res.headers["set-cookie"] as unknown;
  return Array.isArray(raw) ? raw : typeof raw === "string" ? [raw] : [];
};

describe("POST /api/v1/auth/register", () => {
  it("creates the user, a default workspace and an OWNER membership", async () => {
    const reg = await registerUser("reg", "Acme Inc");

    expect(reg.user).toMatchObject({ id: expect.any(String), email: reg.email });
    expect(reg.user).not.toHaveProperty("passwordHash");
    expect(reg.workspace).toMatchObject({ name: "Acme Inc", role: "OWNER" });
    expect(reg.accessToken).toEqual(expect.any(String));
    expect(reg.refreshToken).toEqual(expect.any(String));

    const user = await prisma.user.findUniqueOrThrow({
      where: { id: reg.user.id },
      include: { memberships: { include: { workspace: true } } },
    });
    expect(user.passwordHash).not.toBe(PASSWORD);
    expect(user.passwordHash).toMatch(/^\$2[aby]\$10\$/);
    expect(user.memberships).toHaveLength(1);
    expect(user.memberships[0]).toMatchObject({
      role: "OWNER",
      workspaceId: reg.workspace.id,
      workspace: { name: "Acme Inc" },
    });
    expect(await prisma.refreshToken.count({ where: { userId: reg.user.id } })).toBe(1);
  });

  it("names the default workspace after the email when none is given", async () => {
    const reg = await registerUser("noname");
    expect(reg.workspace.name).toMatch(/^noname-.*'s Workspace$/);
  });

  it("sets HttpOnly SameSite=Lax auth cookies", async () => {
    const res = await api()
      .post("/api/v1/auth/register")
      .send({ email: testEmail("cookie"), password: PASSWORD });
    expect(res.status).toBe(201);

    const cookies = cookieHeader(res);
    const access = cookies.find((c) => c.startsWith("access_token="));
    const refresh = cookies.find((c) => c.startsWith("refresh_token="));
    expect(access).toMatch(/HttpOnly/);
    expect(access).toMatch(/SameSite=Lax/);
    expect(access).toMatch(/Max-Age=900/);
    expect(refresh).toMatch(/HttpOnly/);
    expect(refresh).toMatch(/Path=\/api\/v1\/auth/);
    expect(refresh).toMatch(/Max-Age=604800/);
  });

  it("rejects a duplicate email with 409", async () => {
    const reg = await registerUser("dup");
    const res = await api()
      .post("/api/v1/auth/register")
      .send({ email: reg.email.toUpperCase(), password: PASSWORD });
    expectError(res, 409, "EMAIL_TAKEN");
  });

  it("returns 400 VALIDATION_ERROR for an invalid body", async () => {
    const res = await api()
      .post("/api/v1/auth/register")
      .send({ email: "not-an-email", password: "short" });
    expectError(res, 400, "VALIDATION_ERROR");
    const paths = res.body.error.details.map((d: { path: string }) => d.path);
    expect(paths).toEqual(expect.arrayContaining(["email", "password"]));
  });

  it("returns 400 INVALID_JSON for malformed JSON", async () => {
    const res = await api()
      .post("/api/v1/auth/register")
      .set("Content-Type", "application/json")
      .send("{not json");
    expectError(res, 400, "INVALID_JSON");
  });
});

describe("POST /api/v1/auth/login", () => {
  it("returns 401 with the error envelope for a wrong password", async () => {
    const reg = await registerUser("login");
    const res = await api()
      .post("/api/v1/auth/login")
      .send({ email: reg.email, password: "wrong-password" });
    expectError(res, 401, "INVALID_CREDENTIALS");
  });

  it("returns the same 401 for an unknown email", async () => {
    const res = await api()
      .post("/api/v1/auth/login")
      .send({ email: testEmail("ghost"), password: PASSWORD });
    expectError(res, 401, "INVALID_CREDENTIALS");
  });

  it("issues tokens for valid credentials", async () => {
    const reg = await registerUser("login-ok");
    const res = await api().post("/api/v1/auth/login").send({ email: reg.email, password: PASSWORD });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      user: { id: reg.user.id, email: reg.email },
      accessToken: expect.any(String),
      refreshToken: expect.any(String),
    });
    expect(res.body.data.user).not.toHaveProperty("passwordHash");
  });
});

describe("POST /api/v1/auth/refresh", () => {
  it("rotates the refresh token, and reusing a rotated token fails and revokes the session family", async () => {
    const reg = await registerUser("rotate");

    const first = await api().post("/api/v1/auth/refresh").send({ refreshToken: reg.refreshToken });
    expect(first.status).toBe(200);
    const rotated: string = first.body.data.refreshToken;
    expect(rotated).not.toBe(reg.refreshToken);
    expect(first.body.data.accessToken).toEqual(expect.any(String));

    // Replaying the old token is detected as reuse.
    const reuse = await api().post("/api/v1/auth/refresh").send({ refreshToken: reg.refreshToken });
    expectError(reuse, 401, "REFRESH_TOKEN_REUSED");

    // ...which also revoked the token issued by the legitimate rotation.
    const afterReuse = await api().post("/api/v1/auth/refresh").send({ refreshToken: rotated });
    expectError(afterReuse, 401, "REFRESH_TOKEN_REUSED");

    const active = await prisma.refreshToken.count({ where: { userId: reg.user.id, revokedAt: null } });
    expect(active).toBe(0);
  });

  it("rotates via the refresh_token cookie for browser clients", async () => {
    const agent = request.agent(app);
    const reg = await agent
      .post("/api/v1/auth/register")
      .send({ email: testEmail("agent"), password: PASSWORD });
    expect(reg.status).toBe(201);

    const res = await agent.post("/api/v1/auth/refresh");
    expect(res.status).toBe(200);

    // The cookie jar now holds the new access token.
    const me = await agent.get("/api/v1/auth/me");
    expect(me.status).toBe(200);
    expect(me.body.data.user.email).toBe(reg.body.data.user.email);
  });

  it("rejects an unknown refresh token", async () => {
    const res = await api().post("/api/v1/auth/refresh").send({ refreshToken: "nope" });
    expectError(res, 401, "INVALID_REFRESH_TOKEN");
  });
});

describe("POST /api/v1/auth/logout", () => {
  it("revokes the refresh token and clears cookies", async () => {
    const reg = await registerUser("logout");
    const res = await api().post("/api/v1/auth/logout").send({ refreshToken: reg.refreshToken });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ data: { success: true } });
    expect(cookieHeader(res).some((c) => c.startsWith("access_token=;"))).toBe(true);

    const refresh = await api().post("/api/v1/auth/refresh").send({ refreshToken: reg.refreshToken });
    expect(refresh.status).toBe(401);
  });
});

describe("GET /api/v1/auth/me", () => {
  it("returns the user and their workspaces without the password hash", async () => {
    const reg = await registerUser("me", "Me Space");
    const res = await api().get("/api/v1/auth/me").set(bearer(reg.accessToken));
    expect(res.status).toBe(200);
    expect(res.body.data.user).toEqual({
      id: reg.user.id,
      email: reg.email,
      createdAt: expect.any(String),
    });
    expect(res.body.data.workspaces).toEqual([
      expect.objectContaining({ id: reg.workspace.id, name: "Me Space", role: "OWNER" }),
    ]);
  });

  it("returns 401 without a token", async () => {
    expectError(await api().get("/api/v1/auth/me"), 401, "UNAUTHORIZED");
  });

  it("returns 401 for a tampered token", async () => {
    const reg = await registerUser("tamper");
    const res = await api().get("/api/v1/auth/me").set(bearer(`${reg.accessToken}x`));
    expectError(res, 401, "INVALID_TOKEN");
  });
});

describe("API conventions", () => {
  it("echoes a provided x-correlation-id and generates one otherwise", async () => {
    const withId = await api().get("/health").set("x-correlation-id", "test-corr-123");
    expect(withId.headers["x-correlation-id"]).toBe("test-corr-123");

    const without = await api().get("/health");
    expect(without.headers["x-correlation-id"]).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("returns the error envelope for unknown routes", async () => {
    expectError(await api().get("/api/v1/nope"), 404, "ROUTE_NOT_FOUND");
  });
});
