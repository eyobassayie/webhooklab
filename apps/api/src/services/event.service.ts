import { isUtf8 } from "node:buffer";
import { Prisma, prisma } from "@webhooklab/db";
import type { EventQuery } from "@webhooklab/shared";
import { notFound } from "../lib/errors";

export interface EventSummary {
  id: string;
  endpointId: string;
  method: string;
  contentType: string | null;
  sourceIp: string | null;
  receivedAt: Date;
  byteSize: number;
}

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/** Compare a timestamp(3) column (stored as UTC) against a JS Date, independent of session timezone. */
const utc = (d: Date) => Prisma.sql`(${d.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;

/**
 * Lists an endpoint's events, newest first. Raw SQL because the search has to
 * look inside the bytea body, which Prisma's query API can't filter on.
 */
export async function listForEndpoint(workspaceId: string, endpointId: string, query: EventQuery) {
  const endpoint = await prisma.endpoint.findFirst({
    where: { id: endpointId, workspaceId },
    select: { id: true },
  });
  if (!endpoint) throw notFound("Endpoint not found");

  const conditions = [
    Prisma.sql`"endpointId" = ${endpointId}::uuid`,
    Prisma.sql`"workspaceId" = ${workspaceId}::uuid`,
  ];
  if (query.method) conditions.push(Prisma.sql`"method" = ${query.method}`);
  if (query.from) conditions.push(Prisma.sql`"receivedAt" >= ${utc(query.from)}`);
  if (query.to) conditions.push(Prisma.sql`"receivedAt" <= ${utc(query.to)}`);
  if (query.search) {
    const like = `%${escapeLike(query.search)}%`;
    conditions.push(Prisma.sql`(
      "contentType" ILIKE ${like}
      OR "headers"::text ILIKE ${like}
      OR position(convert_to(${query.search}::text, 'UTF8') in "rawBody") > 0
      OR encode("rawBody", 'escape') ILIKE ${like}
    )`);
  }
  const where = Prisma.join(conditions, " AND ");
  const offset = (query.page - 1) * query.limit;

  const [countRows, rows] = await Promise.all([
    prisma.$queryRaw<{ total: bigint }[]>`
      SELECT count(*) AS total FROM "IncomingEvent" WHERE ${where}`,
    prisma.$queryRaw<EventSummary[]>`
      SELECT "id", "endpointId", "method", "contentType", "sourceIp", "receivedAt",
             octet_length("rawBody")::int AS "byteSize"
      FROM "IncomingEvent"
      WHERE ${where}
      ORDER BY "receivedAt" DESC, "id" DESC
      LIMIT ${query.limit} OFFSET ${offset}`,
  ]);

  const total = Number(countRows[0]?.total ?? 0);
  return {
    data: rows,
    meta: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: Math.ceil(total / query.limit),
    },
  };
}

function decodeBody(raw: Uint8Array) {
  const buf = Buffer.from(raw);
  const validUtf8 = isUtf8(buf);
  const text = buf.toString("utf8");

  let json: { valid: true; value: unknown } | { valid: false } = { valid: false };
  if (validUtf8 && text.trim().length > 0) {
    try {
      json = { valid: true, value: JSON.parse(text) };
    } catch {
      // not JSON
    }
  }

  return {
    /** UTF-8 decoding; invalid sequences become U+FFFD when `isUtf8` is false. */
    text,
    base64: buf.toString("base64"),
    byteSize: buf.length,
    isUtf8: validUtf8,
    json,
  };
}

export async function getOwned(workspaceId: string, id: string) {
  const event = await prisma.incomingEvent.findFirst({ where: { id, workspaceId } });
  if (!event) throw notFound("Event not found");

  const { rawBody, ...rest } = event;
  return { ...rest, body: decodeBody(rawBody) };
}

export async function remove(workspaceId: string, id: string) {
  // P2025 when absent or owned by another workspace → 404 via the error handler.
  await prisma.incomingEvent.delete({ where: { id, workspaceId } });
}
