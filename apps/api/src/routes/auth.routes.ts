import { Router, type Request } from "express";
import { LoginSchema, RefreshTokenSchema, RegisterSchema } from "@webhooklab/shared";
import * as authService from "../services/auth.service";
import { REFRESH_COOKIE, clearAuthCookies, readCookie, setAuthCookies } from "../lib/cookies";
import { authOf, authenticate } from "../middleware/authenticate";

export const authRouter = Router();

/** Body token (API clients) takes precedence over the cookie (browsers). */
function readRefreshToken(req: Request): string | undefined {
  const body = RefreshTokenSchema.safeParse(req.body);
  return body.success ? body.data.refreshToken : readCookie(req, REFRESH_COOKIE);
}

authRouter.post("/register", async (req, res) => {
  const input = RegisterSchema.parse(req.body);
  const { user, workspace, tokens } = await authService.register(input);
  setAuthCookies(res, tokens);
  res.status(201).json({ data: { user, workspace, ...tokens } });
});

authRouter.post("/login", async (req, res) => {
  const input = LoginSchema.parse(req.body);
  const { user, tokens } = await authService.login(input);
  setAuthCookies(res, tokens);
  res.json({ data: { user, ...tokens } });
});

authRouter.post("/refresh", async (req, res) => {
  try {
    const tokens = await authService.refresh(readRefreshToken(req));
    setAuthCookies(res, tokens);
    res.json({ data: tokens });
  } catch (err) {
    clearAuthCookies(res);
    throw err;
  }
});

authRouter.post("/logout", async (req, res) => {
  await authService.logout(readRefreshToken(req));
  clearAuthCookies(res);
  res.json({ data: { success: true } });
});

authRouter.get("/me", authenticate, async (req, res) => {
  res.json({ data: await authService.me(authOf(req).userId) });
});
