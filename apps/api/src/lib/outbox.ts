import { randomUUID } from "node:crypto";
import type { Prisma } from "@webhooklab/db";
import { OUTBOX_DELIVERY_REQUESTED, type DeliveryJobData } from "@webhooklab/shared";

/** Outbox row asking the worker to (re)attempt a delivery. Write it in the same transaction as the delivery change. */
export function deliveryRequested(delivery: DeliveryJobData): Prisma.OutboxEventCreateManyInput {
  return {
    aggregateType: "Delivery",
    aggregateId: delivery.deliveryId,
    eventType: OUTBOX_DELIVERY_REQUESTED,
    payload: { deliveryId: delivery.deliveryId, workspaceId: delivery.workspaceId },
  };
}

/** Deliveries for one event, with ids generated up front so the outbox rows can reference them in a createMany. */
export function newDeliveries(
  eventId: string,
  workspaceId: string,
  destinationIds: string[],
  keyFor: (destinationId: string) => string,
): Prisma.DeliveryCreateManyInput[] {
  return destinationIds.map((destinationId) => ({
    id: randomUUID(),
    eventId,
    destinationId,
    workspaceId,
    status: "PENDING",
    idempotencyKey: keyFor(destinationId),
  }));
}

export async function writeDeliveries(tx: Prisma.TransactionClient, deliveries: Prisma.DeliveryCreateManyInput[]) {
  if (deliveries.length === 0) return;
  await tx.delivery.createMany({ data: deliveries });
  await tx.outboxEvent.createMany({
    data: deliveries.map((d) => deliveryRequested({ deliveryId: d.id!, workspaceId: d.workspaceId })),
  });
}
