import { Router } from "express";
import { EventListQuerySchema, ReplayEventSchema } from "@webhooklab/shared";
import * as deliveryService from "../services/delivery.service";
import * as eventService from "../services/event.service";
import { parseId } from "../lib/ids";
import { authenticate } from "../middleware/authenticate";
import { requireWorkspace, workspaceOf } from "../middleware/require-workspace";

export const eventRouter = Router();
eventRouter.use(authenticate, requireWorkspace("header"));

const eventId = (id: string | undefined) => parseId(id, "Event not found");

eventRouter.get("/", async (req, res) => {
  const query = EventListQuerySchema.parse(req.query);
  res.json(await eventService.list(workspaceOf(req).id, query));
});

eventRouter.get("/:id", async (req, res) => {
  res.json({ data: await eventService.getOwned(workspaceOf(req).id, eventId(req.params.id)) });
});

eventRouter.delete("/:id", async (req, res) => {
  await eventService.remove(workspaceOf(req).id, eventId(req.params.id));
  res.status(204).end();
});

eventRouter.post("/:id/replay", async (req, res) => {
  const id = eventId(req.params.id);
  const input = ReplayEventSchema.parse(req.body ?? {});
  const { created, deliveries } = await deliveryService.replayEvent(workspaceOf(req).id, id, input);
  res.status(created ? 201 : 200).json({ data: deliveries });
});
