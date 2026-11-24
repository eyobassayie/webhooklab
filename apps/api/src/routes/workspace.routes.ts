import { Router } from "express";
import { CreateWorkspaceSchema } from "@webhooklab/shared";
import * as workspaceService from "../services/workspace.service";
import { authOf, authenticate } from "../middleware/authenticate";
import { requireWorkspace, workspaceOf } from "../middleware/require-workspace";

export const workspaceRouter = Router();
workspaceRouter.use(authenticate);

workspaceRouter.get("/", async (req, res) => {
  res.json({ data: await workspaceService.listForUser(authOf(req).userId) });
});

workspaceRouter.post("/", async (req, res) => {
  const input = CreateWorkspaceSchema.parse(req.body);
  res.status(201).json({ data: await workspaceService.create(authOf(req).userId, input) });
});

workspaceRouter.get("/:id", requireWorkspace("param"), async (req, res) => {
  res.json({ data: await workspaceService.getForMember(workspaceOf(req)) });
});

workspaceRouter.get("/:id/stats", requireWorkspace("param"), async (req, res) => {
  res.json({ data: await workspaceService.stats(workspaceOf(req).id) });
});
