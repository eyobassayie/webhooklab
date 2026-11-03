import { z } from "zod";

export const DeliveryStatus = z.enum([
  "PENDING",
  "QUEUED",
  "PROCESSING",
  "RETRY_SCHEDULED",
  "SUCCEEDED",
  "FAILED",
  "CANCELLED",
]);
export type DeliveryStatus = z.infer<typeof DeliveryStatus>;

export const MembershipRole = z.enum(["OWNER", "ADMIN", "MEMBER"]);
export type MembershipRole = z.infer<typeof MembershipRole>;

/** Inbound capture endpoint (receives webhooks at /in/:publicId). */
export const CreateEndpointSchema = z.object({
  name: z.string().trim().min(1).max(100),
  expiresAt: z.coerce.date().optional(),
});
export type CreateEndpointInput = z.infer<typeof CreateEndpointSchema>;

/** Outbound destination that captured events are forwarded to. */
export const CreateDestinationSchema = z.object({
  name: z.string().trim().min(1).max(100),
  url: z.url({ protocol: /^https?$/ }),
});
export type CreateDestinationInput = z.infer<typeof CreateDestinationSchema>;
