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

const DestinationName = z.string().trim().min(1).max(100);

/**
 * Syntactic URL check only. Whether the host is a public address is decided by
 * the server-side SSRF check (DNS needed), which reports SSRF_BLOCKED.
 */
const DestinationUrl = z
  .url({ protocol: /^https?$/, message: "must be an http(s) URL" })
  .max(2048)
  // Zod 4 runs refinements even after z.url() fails, so this must not throw.
  .refine((u) => {
    const parsed = URL.parse(u);
    return !parsed || (!parsed.username && !parsed.password);
  }, "must not contain credentials");

/** Outbound destination that captured events are forwarded to. */
export const CreateDestinationSchema = z.object({
  name: DestinationName,
  url: DestinationUrl,
  /** Signing secret; generated (whsec_...) when omitted. */
  secret: z.string().min(16).max(256).optional(),
  active: z.boolean().optional(),
});
export type CreateDestinationInput = z.infer<typeof CreateDestinationSchema>;

export const UpdateDestinationSchema = z
  .object({ name: DestinationName, url: DestinationUrl, active: z.boolean() })
  .partial()
  .refine((v) => Object.keys(v).length > 0, "provide at least one of name, url, active");
export type UpdateDestinationInput = z.infer<typeof UpdateDestinationSchema>;
