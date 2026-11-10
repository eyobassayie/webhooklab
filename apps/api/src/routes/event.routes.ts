import { Router } from "express";
import * as eventService from "../services/event.service";
import { parseId } from "../lib/ids";
import { authenticate } from "../middleware/authenticate";
import { requireWorkspace, workspaceOf } from "../middleware/require-workspace";

export const eventRouter = Router();
eventRouter.use(authenticate, requireWorkspace("header"));

const eventId = (id: string | undefined) => parseId(id, "Event not found");

eventRouter.get("/:id", async (req, res) => {
  res.json({ data: await eventService.getOwned(workspaceOf(req).id, eventId(req.params.id)) });
});

eventRouter.delete("/:id", async (req, res) => {
  await eventService.remove(workspaceOf(req).id, eventId(req.params.id));
  res.status(204).end();
});
