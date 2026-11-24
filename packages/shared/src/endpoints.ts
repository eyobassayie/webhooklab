import { z } from "zod";

export const INGEST_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
export const IngestMethod = z.enum(INGEST_METHODS);
export type IngestMethod = z.infer<typeof IngestMethod>;

const EndpointName = z.string().trim().min(1).max(100);

const FutureDate = z.coerce
  .date()
  .refine((d) => d.getTime() > Date.now(), "must be in the future");

export const CreateEndpointSchema = z.object({
  name: EndpointName,
  expiresAt: FutureDate.optional(),
  active: z.boolean().optional(),
});
export type CreateEndpointInput = z.infer<typeof CreateEndpointSchema>;

export const UpdateEndpointSchema = z
  .object({
    name: EndpointName,
    active: z.boolean(),
    /** `null` removes the expiry. */
    expiresAt: FutureDate.nullable(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, "provide at least one of name, active, expiresAt");
export type UpdateEndpointInput = z.infer<typeof UpdateEndpointSchema>;

const EventQueryFields = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  method: z
    .string()
    .transform((m) => m.toUpperCase())
    .pipe(IngestMethod)
    .optional(),
  /** Matched against body text, header names/values and content type. */
  search: z.string().trim().min(1).max(200).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
});

const fromBeforeTo = (q: { from?: Date; to?: Date }) => !q.from || !q.to || q.from <= q.to;
const fromBeforeToError = { message: "from must be before to", path: ["from"] };

/** Query for /endpoints/:id/events. */
export const EventQuerySchema = EventQueryFields.refine(fromBeforeTo, fromBeforeToError);
export type EventQuery = z.infer<typeof EventQuerySchema>;

/** Query for /events: the same filters across every endpoint in the workspace. */
export const EventListQuerySchema = EventQueryFields.extend({
  endpointId: z.uuid().optional(),
}).refine(fromBeforeTo, fromBeforeToError);
export type EventListQuery = z.infer<typeof EventListQuerySchema>;
