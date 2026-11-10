import { prisma, type MembershipRole } from "@webhooklab/db";
import type { CreateWorkspaceInput } from "@webhooklab/shared";
import { notFound } from "../lib/errors";

export async function findMembership(userId: string, workspaceId: string) {
  return prisma.membership.findUnique({
    where: { userId_workspaceId: { userId, workspaceId } },
    select: { workspaceId: true, role: true },
  });
}

export async function listForUser(userId: string) {
  const memberships = await prisma.membership.findMany({
    where: { userId },
    select: { role: true, workspace: true },
    orderBy: { workspace: { createdAt: "asc" } },
  });
  return memberships.map((m) => ({ ...m.workspace, role: m.role }));
}

export async function create(userId: string, input: CreateWorkspaceInput) {
  return prisma.$transaction(async (tx) => {
    const workspace = await tx.workspace.create({ data: { name: input.name } });
    await tx.membership.create({
      data: { userId, workspaceId: workspace.id, role: "OWNER" },
    });
    return { ...workspace, role: "OWNER" as const };
  });
}

/** Caller must already have passed `requireWorkspace` for this workspace. */
export async function getForMember(workspace: { id: string; role: MembershipRole }) {
  const found = await prisma.workspace.findUnique({ where: { id: workspace.id } });
  if (!found) throw notFound("Workspace not found");
  return { ...found, role: workspace.role };
}
