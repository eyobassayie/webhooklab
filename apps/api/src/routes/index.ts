import { Router, type RequestHandler } from "express";
import type { Realtime } from "../realtime";
import { authRouter } from "./auth.routes";
import { deliveryRouter } from "./delivery.routes";
import { destinationRouter } from "./destination.routes";
import { endpointRouter } from "./endpoint.routes";
import { eventRouter } from "./event.routes";
import { workspaceRouter } from "./workspace.routes";

export function apiV1(authLimiter: RequestHandler, realtime: Realtime) {
  const router = Router();
  router.use("/auth", authLimiter, authRouter);
  router.use("/workspaces", workspaceRouter);
  router.use("/endpoints", endpointRouter);
  router.use("/events", eventRouter);
  router.use("/destinations", destinationRouter);
  router.use("/deliveries", deliveryRouter(realtime));
  return router;
}
