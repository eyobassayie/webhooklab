import { Router } from "express";
import { CreateEndpointSchema, EventQuerySchema, UpdateEndpointSchema } from "@webhooklab/shared";
import * as endpointService from "../services/endpoint.service";
import * as eventService from "../services/event.service";
import { parseId } from "../lib/ids";
import { authenticate } from "../middleware/authenticate";
import { requireWorkspace, workspaceOf } from "../middleware/require-workspace";

export const endpointRouter = Router();
endpointRouter.use(authenticate, requireWorkspace("header"));

const endpointId = (id: string | undefined) => parseId(id, "Endpoint not found");

endpointRouter.get("/", async (req, res) => {
  res.json({ data: await endpointService.list(workspaceOf(req).id) });
});

endpointRouter.post("/", async (req, res) => {
  const input = CreateEndpointSchema.parse(req.body);
  res.status(201).json({ data: await endpointService.create(workspaceOf(req).id, input) });
});

endpointRouter.get("/:id", async (req, res) => {
  res.json({ data: await endpointService.getOwned(workspaceOf(req).id, endpointId(req.params.id)) });
});

endpointRouter.patch("/:id", async (req, res) => {
  const id = endpointId(req.params.id);
  const input = UpdateEndpointSchema.parse(req.body);
  res.json({ data: await endpointService.update(workspaceOf(req).id, id, input) });
});

endpointRouter.delete("/:id", async (req, res) => {
  await endpointService.remove(workspaceOf(req).id, endpointId(req.params.id));
  res.status(204).end();
});

endpointRouter.post("/:id/rotate-token", async (req, res) => {
  res.json({ data: await endpointService.rotatePublicId(workspaceOf(req).id, endpointId(req.params.id)) });
});

endpointRouter.get("/:id/events", async (req, res) => {
  const id = endpointId(req.params.id);
  const query = EventQuerySchema.parse(req.query);
  res.json(await eventService.listForEndpoint(workspaceOf(req).id, id, query));
});
