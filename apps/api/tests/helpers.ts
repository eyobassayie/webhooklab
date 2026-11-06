import { randomUUID } from "node:crypto";
import request from "supertest";
import { expect } from "vitest";
import { createApp } from "../src/app";
import { TEST_EMAIL_DOMAIN } from "./load-env";

export const app = createApp();
export const api = () => request(app);

export const PASSWORD = "correct-horse-battery-staple";

export function testEmail(label = "user") {
  return `${label}-${randomUUID()}@${TEST_EMAIL_DOMAIN}`;
}

export interface RegisteredUser {
  email: string;
  password: string;
  user: { id: string; email: string };
  workspace: { id: string; name: string; role: string };
  accessToken: string;
  refreshToken: string;
}

export async function registerUser(label = "user", workspaceName?: string): Promise<RegisteredUser> {
  const email = testEmail(label);
  const res = await api()
    .post("/api/v1/auth/register")
    .send({ email, password: PASSWORD, workspaceName });
  expect(res.status).toBe(201);
  return { email, password: PASSWORD, ...res.body.data };
}

export const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

/** Asserts the standard `{ error: { code, message } }` envelope. */
export function expectError(res: request.Response, status: number, code: string) {
  expect(res.status).toBe(status);
  expect(res.body).toEqual({
    error: expect.objectContaining({ code, message: expect.any(String) }),
  });
}
