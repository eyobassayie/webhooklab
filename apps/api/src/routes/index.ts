import { Router, type RequestHandler } from "express";
import { authRouter } from "./auth.routes";
import { destinationRouter } from "./destination.routes";
import { endpointRouter } from "./endpoint.routes";
import { eventRouter } from "./event.routes";
import { workspaceRouter } from "./workspace.routes";

export function apiV1(authLimiter: RequestHandler) {
  const router = Router();
  router.use("/auth", authLimiter, authRouter);
  router.use("/workspaces", workspaceRouter);
  router.use("/endpoints", endpointRouter);
  router.use("/events", eventRouter);
  router.use("/destinations", destinationRouter);
  return router;
}
