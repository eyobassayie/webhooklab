import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

export const CORRELATION_HEADER = "x-correlation-id";
const VALID_ID = /^[A-Za-z0-9._:-]{1,128}$/;

/**
 * Reuses a well-formed incoming x-correlation-id or generates one, and echoes it
 * on the response. Used as pino-http's genReqId, so every req.log line carries it.
 */
export function resolveCorrelationId(req: IncomingMessage, res: ServerResponse): string {
  const incoming = req.headers[CORRELATION_HEADER];
  const id = typeof incoming === "string" && VALID_ID.test(incoming) ? incoming : randomUUID();
  res.setHeader(CORRELATION_HEADER, id);
  return id;
}
