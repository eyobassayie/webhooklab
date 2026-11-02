import { z } from "zod";

export const DeliveryStatus = z.enum(["PENDING", "DELIVERED", "FAILED"]);
export type DeliveryStatus = z.infer<typeof DeliveryStatus>;

export const CreateEndpointSchema = z.object({
  name: z.string().trim().min(1).max(100),
  targetUrl: z.url({ protocol: /^https?$/ }),
  eventTypes: z.array(z.string().trim().min(1)).min(1),
});
export type CreateEndpointInput = z.infer<typeof CreateEndpointSchema>;

export const PublishEventSchema = z.object({
  eventType: z.string().trim().min(1),
  payload: z.record(z.string(), z.unknown()),
  idempotencyKey: z.string().trim().min(1).max(255),
});
export type PublishEventInput = z.infer<typeof PublishEventSchema>;
