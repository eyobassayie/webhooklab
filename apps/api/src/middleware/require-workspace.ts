import type { Request, RequestHandler } from "express";
import { z } from "zod";
import { AppError, notFound } from "../lib/errors";
import { findMembership } from "../services/workspace.service";
import { authOf } from "./authenticate";

export const WORKSPACE_HEADER = "x-workspace-id";
const WorkspaceId = z.uuid();

/**
 * Resolves the workspace from the `:id` route param or the x-workspace-id
 * header and checks the caller is a member. Non-members get 404 so that other
 * tenants' workspace IDs are indistinguishable from IDs that don't exist.
 *
 * The source is explicit so that a route like /endpoints/:id can never have
 * its endpoint id mistaken for a workspace id.
 */
export function requireWorkspace(source: "param" | "header"): RequestHandler {
  return async (req, _res, next) => {
    const { userId } = authOf(req);
    const raw = source === "param" ? req.params.id : req.get(WORKSPACE_HEADER);
    if (raw === undefined) {
      throw new AppError(400, "WORKSPACE_REQUIRED", `Missing ${WORKSPACE_HEADER} header`);
    }

    const parsed = WorkspaceId.safeParse(raw);
    if (!parsed.success) throw notFound("Workspace not found");

    const membership = await findMembership(userId, parsed.data);
    if (!membership) throw notFound("Workspace not found");

    req.workspace = { id: membership.workspaceId, role: membership.role };
    next();
  };
}

/** The verified workspace; use only behind `requireWorkspace`. */
export function workspaceOf(req: Request) {
  if (!req.workspace) throw new AppError(500, "INTERNAL_ERROR", "Workspace not resolved");
  return req.workspace;
}
