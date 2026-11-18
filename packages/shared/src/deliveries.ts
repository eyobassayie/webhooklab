import { z } from "zod";
import { DeliveryStatus } from "./schemas";

export const DeliveryQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: DeliveryStatus.optional(),
  destinationId: z.uuid().optional(),
  eventId: z.uuid().optional(),
});
export type DeliveryQuery = z.infer<typeof DeliveryQuerySchema>;

export const ReplayEventSchema = z.object({
  /** Replay to one destination; omitted = every active destination in the workspace. */
  destinationId: z.uuid().optional(),
  /** Repeating a key returns the delivery it created instead of a new one. */
  idempotencyKey: z.string().trim().min(1).max(200).optional(),
});
export type ReplayEventInput = z.infer<typeof ReplayEventSchema>;

/** Job payload on the delivery queue: identifiers only, never secrets or bodies. */
export const DeliveryJobSchema = z.object({
  deliveryId: z.uuid(),
  workspaceId: z.uuid(),
});
export type DeliveryJobData = z.infer<typeof DeliveryJobSchema>;
