import { randomBytes } from "node:crypto";
import { z } from "zod";
import { notFound } from "./errors";

const Uuid = z.uuid();

/** Parses a route id; malformed ids are treated as "not found". */
export function parseId(value: string | undefined, message = "Resource not found"): string {
  const parsed = Uuid.safeParse(value);
  if (!parsed.success) throw notFound(message);
  return parsed.data;
}

/** Unguessable public endpoint id: `wh_` + 96 bits of randomness as hex. */
export function generatePublicId(): string {
  return `wh_${randomBytes(12).toString("hex")}`;
}
