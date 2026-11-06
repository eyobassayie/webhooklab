import type { Request, RequestHandler } from "express";
import { z } from "zod";
import { prisma } from "@webhooklab/db";
import { AppError, notFound } from "../lib/errors";
import { authOf } from "./authenticate";

const WorkspaceId = z.uuid();

/**
 * Resolves the workspace from the :id param or the x-workspace-id header and
 * checks the caller is a member. Non-members get 404 so that workspace IDs
 * belonging to other tenants are indistinguishable from IDs that don't exist.
 */
export const requireWorkspace: RequestHandler = async (req, _res, next) => {
  const { userId } = authOf(req);
  const parsed = WorkspaceId.safeParse(req.params.id ?? req.get("x-workspace-id"));
  if (!parsed.success) throw notFound("Workspace not found");

  const membership = await prisma.membership.findUnique({
    where: { userId_workspaceId: { userId, workspaceId: parsed.data } },
    select: { workspaceId: true, role: true },
  });
  if (!membership) throw notFound("Workspace not found");

  req.workspace = { id: membership.workspaceId, role: membership.role };
  next();
};

/** The verified workspace; use only behind `requireWorkspace`. */
export function workspaceOf(req: Request) {
  if (!req.workspace) throw new AppError(500, "INTERNAL_ERROR", "Workspace not resolved");
  return req.workspace;
}
