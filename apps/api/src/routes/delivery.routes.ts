import { Router } from "express";
import { DeliveryQuerySchema } from "@webhooklab/shared";
import * as deliveryService from "../services/delivery.service";
import { parseId } from "../lib/ids";
import { authenticate } from "../middleware/authenticate";
import { requireWorkspace, workspaceOf } from "../middleware/require-workspace";
import type { Realtime } from "../realtime";

const deliveryId = (id: string | undefined) => parseId(id, "Delivery not found");

export function deliveryRouter(realtime: Realtime) {
  const router = Router();
  router.use(authenticate, requireWorkspace("header"));

  router.get("/", async (req, res) => {
    const query = DeliveryQuerySchema.parse(req.query);
    res.json(await deliveryService.list(workspaceOf(req).id, query));
  });

  router.get("/:id", async (req, res) => {
    res.json({ data: await deliveryService.getOwned(workspaceOf(req).id, deliveryId(req.params.id)) });
  });

  router.get("/:id/attempts", async (req, res) => {
    res.json({ data: await deliveryService.listAttempts(workspaceOf(req).id, deliveryId(req.params.id)) });
  });

  router.post("/:id/retry", async (req, res) => {
    res.status(202).json({ data: await deliveryService.retry(workspaceOf(req).id, deliveryId(req.params.id)) });
  });

  router.post("/:id/cancel", async (req, res) => {
    const delivery = await deliveryService.cancel(workspaceOf(req).id, deliveryId(req.params.id));
    realtime.deliveryEvent(deliveryService.toEventMessage(delivery, "delivery.cancelled"));
    res.json({ data: delivery });
  });

  return router;
}
