import { prisma, type Endpoint } from "@webhooklab/db";
import type { CreateEndpointInput, UpdateEndpointInput } from "@webhooklab/shared";
import { env } from "../env";
import { notFound } from "../lib/errors";
import { generatePublicId } from "../lib/ids";

const endpointNotFound = () => notFound("Endpoint not found");

function present(endpoint: Endpoint, eventCount?: number) {
  return {
    ...endpoint,
    url: `${env.API_URL}/in/${endpoint.publicId}`,
    ...(eventCount === undefined ? {} : { eventCount }),
  };
}

export async function list(workspaceId: string) {
  const endpoints = await prisma.endpoint.findMany({
    where: { workspaceId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    include: { _count: { select: { incomingEvents: true } } },
  });
  return endpoints.map(({ _count, ...e }) => present(e, _count.incomingEvents));
}

export async function create(workspaceId: string, input: CreateEndpointInput) {
  const endpoint = await prisma.endpoint.create({
    data: {
      workspaceId,
      publicId: generatePublicId(),
      name: input.name,
      active: input.active ?? true,
      expiresAt: input.expiresAt ?? null,
    },
  });
  return present(endpoint, 0);
}

/** Throws 404 unless the endpoint exists in this workspace. */
export async function getOwned(workspaceId: string, id: string) {
  const endpoint = await prisma.endpoint.findFirst({
    where: { id, workspaceId },
    include: { _count: { select: { incomingEvents: true } } },
  });
  if (!endpoint) throw endpointNotFound();
  const { _count, ...e } = endpoint;
  return present(e, _count.incomingEvents);
}

// update/delete with { id, workspaceId }: a P2025 (no row) becomes a 404 in the
// error handler, so another tenant's endpoint is indistinguishable from none.

export async function update(workspaceId: string, id: string, input: UpdateEndpointInput) {
  const endpoint = await prisma.endpoint.update({
    where: { id, workspaceId },
    data: input,
  });
  return present(endpoint);
}

export async function remove(workspaceId: string, id: string) {
  await prisma.endpoint.delete({ where: { id, workspaceId } });
}

/** Issues a new publicId; the old ingestion URL stops working immediately. */
export async function rotatePublicId(workspaceId: string, id: string) {
  const endpoint = await prisma.endpoint.update({
    where: { id, workspaceId },
    data: { publicId: generatePublicId() },
  });
  return present(endpoint);
}
