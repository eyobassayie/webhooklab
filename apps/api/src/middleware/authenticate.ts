import type { Request, RequestHandler } from "express";
import { unauthorized } from "../lib/errors";
import { ACCESS_COOKIE, readCookie } from "../lib/cookies";
import { verifyAccessToken } from "../lib/tokens";

/** Accepts `Authorization: Bearer <token>` or the access_token cookie. */
export const authenticate: RequestHandler = (req, _res, next) => {
  let token: string | undefined;
  const header = req.get("authorization");
  if (header) {
    const [scheme, value, ...rest] = header.split(" ");
    if (scheme?.toLowerCase() !== "bearer" || !value || rest.length > 0) {
      throw unauthorized("Malformed Authorization header", "INVALID_TOKEN");
    }
    token = value;
  } else {
    token = readCookie(req, ACCESS_COOKIE);
  }
  if (!token) throw unauthorized();

  req.auth = verifyAccessToken(token);
  next();
};

/** The authenticated user; use only behind `authenticate`. */
export function authOf(req: Request): { userId: string } {
  if (!req.auth) throw unauthorized();
  return req.auth;
}
