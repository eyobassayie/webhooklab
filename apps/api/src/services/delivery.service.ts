import { randomUUID } from "node:crypto";
import { Prisma, prisma, type DeliveryStatus } from "@webhooklab/db";
import type { DeliveryEventMessage, DeliveryQuery, ReplayEventInput } from "@webhooklab/shared";
import { AppError, notFound } from "../lib/errors";
import { deliveryRequested, newDeliveries, writeDeliveries } from "../lib/outbox";

/** Never includes the destination's secretEncrypted. */
const deliverySelect = {
  id: true,
  eventId: true,
  destinationId: true,
  workspaceId: true,
  status: true,
  attemptCount: true,
  idempotencyKey: true,
  createdAt: true,
  updatedAt: true,
  destination: { select: { id: true, name: true, url: true, active: true } },
  event: { select: { id: true, endpointId: true, method: true, contentType: true, receivedAt: true } },
} satisfies Prisma.DeliverySelect;

const deliveryNotFound = () => notFound("Delivery not found");
const CANCELLABLE: DeliveryStatus[] = ["PENDING", "QUEUED", "RETRY_SCHEDULED"];
/** Only finished deliveries can be retried; anything in flight already has a job coming. */
const RETRYABLE: DeliveryStatus[] = ["SUCCEEDED", "FAILED", "CANCELLED"];

export async function list(workspaceId: string, query: DeliveryQuery) {
  const where: Prisma.DeliveryWhereInput = {
    workspaceId,
    ...(query.status && { status: query.status }),
    ...(query.destinationId && { destinationId: query.destinationId }),
    ...(query.eventId && { eventId: query.eventId }),
  };
  const [total, rows] = await Promise.all([
    prisma.delivery.count({ where }),
    prisma.delivery.findMany({
      where,
      select: {
        ...deliverySelect,
        attempts: { orderBy: { attemptNumber: "desc" }, take: 1, select: { responseStatus: true } },
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (query.page - 1) * query.limit,
      take: query.limit,
    }),
  ]);
  return {
    data: rows.map(({ attempts, ...d }) => ({ ...d, lastResponseStatus: attempts[0]?.responseStatus ?? null })),
    meta: { page: query.page, limit: query.limit, total, totalPages: Math.ceil(total / query.limit) },
  };
}

export async function getOwned(workspaceId: string, id: string) {
  const delivery = await prisma.delivery.findFirst({
    where: { id, workspaceId },
    select: {
      ...deliverySelect,
      attempts: { orderBy: { attemptNumber: "desc" }, take: 1 },
    },
  });
  if (!delivery) throw deliveryNotFound();
  const { attempts, ...rest } = delivery;
  return { ...rest, lastAttempt: attempts[0] ?? null };
}

export async function listAttempts(workspaceId: string, id: string) {
  const delivery = await prisma.delivery.findFirst({ where: { id, workspaceId }, select: { id: true } });
  if (!delivery) throw deliveryNotFound();
  return prisma.deliveryAttempt.findMany({
    where: { deliveryId: id },
    orderBy: { attemptNumber: "asc" },
  });
}

/**
 * Re-queues a finished delivery: status back to PENDING plus a new outbox row,
 * atomically. The conditional update means two concurrent retries (a double
 * click) can't both enqueue: the second sees PENDING and gets a 409.
 */
export async function retry(workspaceId: string, id: string) {
  return prisma.$transaction(async (tx) => {
    const { count } = await tx.delivery.updateMany({
      where: { id, workspaceId, status: { in: RETRYABLE } },
      data: { status: "PENDING" },
    });
    if (count === 0) {
      const current = await tx.delivery.findFirst({ where: { id, workspaceId }, select: { status: true } });
      if (!current) throw deliveryNotFound();
      if (current.status === "PROCESSING") {
        throw new AppError(409, "DELIVERY_IN_PROGRESS", "Delivery is being processed; try again when it finishes");
      }
      throw new AppError(409, "DELIVERY_ALREADY_QUEUED", `Delivery is already ${current.status}; it will be attempted shortly`);
    }
    await tx.outboxEvent.create({ data: deliveryRequested({ deliveryId: id, workspaceId }) });
    return tx.delivery.findUniqueOrThrow({ where: { id }, select: deliverySelect });
  });
}

export async function cancel(workspaceId: string, id: string) {
  const { count } = await prisma.delivery.updateMany({
    where: { id, workspaceId, status: { in: CANCELLABLE } },
    data: { status: "CANCELLED" },
  });
  if (count === 0) {
    const current = await prisma.delivery.findFirst({ where: { id, workspaceId }, select: { status: true } });
    if (!current) throw deliveryNotFound();
    throw new AppError(409, "DELIVERY_NOT_CANCELLABLE", `A ${current.status} delivery cannot be cancelled`);
  }
  return prisma.delivery.findUniqueOrThrow({ where: { id }, select: deliverySelect });
}

export function toEventMessage(
  delivery: { id: string; workspaceId: string; status: DeliveryStatus; attemptCount: number },
  type: DeliveryEventMessage["type"],
): DeliveryEventMessage {
  return { type, deliveryId: delivery.id, workspaceId: delivery.workspaceId, status: delivery.status, attemptCount: delivery.attemptCount };
}

/**
 * Creates new deliveries for an existing event (one destination, or every
 * active destination). With an idempotencyKey, repeating the request returns
 * the deliveries it created. Keys are namespaced per workspace (and
 * destination), so tenants can't collide with, or observe, each other's keys.
 */
export async function replayEvent(workspaceId: string, eventId: string, input: ReplayEventInput) {
  const event = await prisma.incomingEvent.findFirst({ where: { id: eventId, workspaceId }, select: { id: true } });
  if (!event) throw notFound("Event not found");

  let destinationIds: string[];
  if (input.destinationId) {
    const destination = await prisma.destination.findFirst({
      where: { id: input.destinationId, workspaceId },
      select: { id: true, active: true },
    });
    if (!destination) throw notFound("Destination not found");
    if (!destination.active) throw new AppError(409, "DESTINATION_INACTIVE", "Destination is inactive");
    destinationIds = [destination.id];
  } else {
    const destinations = await prisma.destination.findMany({
      where: { workspaceId, active: true },
      select: { id: true },
      orderBy: { createdAt: "asc" },
    });
    if (destinations.length === 0) throw new AppError(409, "NO_ACTIVE_DESTINATIONS", "Workspace has no active destinations");
    destinationIds = destinations.map((d) => d.id);
  }

  const keyByDestination = new Map(
    destinationIds.map((destinationId) => [
      destinationId,
      input.idempotencyKey
        ? `replay:${workspaceId}:${destinationId}:${input.idempotencyKey}`
        : `replay:${eventId}:${destinationId}:${randomUUID()}`,
    ]),
  );
  const keyFor = (destinationId: string) => keyByDestination.get(destinationId)!;
  const keys = [...keyByDestination.values()];

  const existing = () =>
    prisma.delivery.findMany({ where: { idempotencyKey: { in: keys }, workspaceId }, select: deliverySelect });

  if (input.idempotencyKey) {
    const found = await existing();
    if (found.length === keys.length) return { created: false, deliveries: found };
  }

  try {
    await prisma.$transaction(async (tx) => {
      const present = new Set(
        (await tx.delivery.findMany({ where: { idempotencyKey: { in: keys } }, select: { idempotencyKey: true } })).map(
          (d) => d.idempotencyKey,
        ),
      );
      const missing = destinationIds.filter((id) => !present.has(keyFor(id)));
      await writeDeliveries(tx, newDeliveries(eventId, workspaceId, missing, keyFor));
    });
  } catch (err) {
    // A concurrent request with the same key won the race: return what it created.
    if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")) throw err;
  }
  return { created: true, deliveries: await existing() };
}
