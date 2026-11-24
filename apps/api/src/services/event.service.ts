import { isUtf8 } from "node:buffer";
import { Prisma, prisma } from "@webhooklab/db";
import type { EventListQuery } from "@webhooklab/shared";
import { notFound } from "../lib/errors";

export interface EventSummary {
  id: string;
  endpointId: string;
  endpointName: string;
  method: string;
  contentType: string | null;
  sourceIp: string | null;
  receivedAt: Date;
  byteSize: number;
}

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/** Compare a timestamp(3) column (stored as UTC) against a JS Date, independent of session timezone. */
const utc = (d: Date) => Prisma.sql`(${d.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;

/** Lists one endpoint's events; 404 unless the endpoint is in this workspace. */
export async function listForEndpoint(workspaceId: string, endpointId: string, query: Omit<EventListQuery, "endpointId">) {
  const endpoint = await prisma.endpoint.findFirst({
    where: { id: endpointId, workspaceId },
    select: { id: true },
  });
  if (!endpoint) throw notFound("Endpoint not found");
  return list(workspaceId, { ...query, endpointId });
}

/**
 * Lists the workspace's events, newest first, optionally for one endpoint.
 * Raw SQL because the search has to look inside the bytea body, which
 * Prisma's query API can't filter on.
 */
export async function list(workspaceId: string, query: EventListQuery) {
  const conditions = [Prisma.sql`e."workspaceId" = ${workspaceId}::uuid`];
  if (query.endpointId) conditions.push(Prisma.sql`e."endpointId" = ${query.endpointId}::uuid`);
  if (query.method) conditions.push(Prisma.sql`e."method" = ${query.method}`);
  if (query.from) conditions.push(Prisma.sql`e."receivedAt" >= ${utc(query.from)}`);
  if (query.to) conditions.push(Prisma.sql`e."receivedAt" <= ${utc(query.to)}`);
  if (query.search) {
    const like = `%${escapeLike(query.search)}%`;
    conditions.push(Prisma.sql`(
      e."contentType" ILIKE ${like}
      OR e."headers"::text ILIKE ${like}
      OR position(convert_to(${query.search}::text, 'UTF8') in e."rawBody") > 0
      OR encode(e."rawBody", 'escape') ILIKE ${like}
    )`);
  }
  const where = Prisma.join(conditions, " AND ");
  const offset = (query.page - 1) * query.limit;

  const [countRows, rows] = await Promise.all([
    prisma.$queryRaw<{ total: bigint }[]>`
      SELECT count(*) AS total FROM "IncomingEvent" e WHERE ${where}`,
    prisma.$queryRaw<EventSummary[]>`
      SELECT e."id", e."endpointId", p."name" AS "endpointName", e."method", e."contentType",
             e."sourceIp", e."receivedAt", octet_length(e."rawBody")::int AS "byteSize"
      FROM "IncomingEvent" e
      JOIN "Endpoint" p ON p."id" = e."endpointId"
      WHERE ${where}
      ORDER BY e."receivedAt" DESC, e."id" DESC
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
