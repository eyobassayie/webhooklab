import { Router } from "express";
import { CreateDestinationSchema, UpdateDestinationSchema } from "@webhooklab/shared";
import * as destinationService from "../services/destination.service";
import { parseId } from "../lib/ids";
import { authenticate } from "../middleware/authenticate";
import { requireWorkspace, workspaceOf } from "../middleware/require-workspace";

export const destinationRouter = Router();
destinationRouter.use(authenticate, requireWorkspace("header"));

const destinationId = (id: string | undefined) => parseId(id, "Destination not found");

destinationRouter.get("/", async (req, res) => {
  res.json({ data: await destinationService.list(workspaceOf(req).id) });
});

destinationRouter.post("/", async (req, res) => {
  const input = CreateDestinationSchema.parse(req.body);
  res.status(201).json({ data: await destinationService.create(workspaceOf(req).id, input) });
});

destinationRouter.get("/:id", async (req, res) => {
  res.json({ data: await destinationService.getOwned(workspaceOf(req).id, destinationId(req.params.id)) });
});

destinationRouter.patch("/:id", async (req, res) => {
  const id = destinationId(req.params.id);
  const input = UpdateDestinationSchema.parse(req.body);
  res.json({ data: await destinationService.update(workspaceOf(req).id, id, input) });
});

destinationRouter.post("/:id/rotate-secret", async (req, res) => {
  res.json({ data: await destinationService.rotateSecret(workspaceOf(req).id, destinationId(req.params.id)) });
});

destinationRouter.delete("/:id", async (req, res) => {
  await destinationService.remove(workspaceOf(req).id, destinationId(req.params.id));
  res.status(204).end();
});
