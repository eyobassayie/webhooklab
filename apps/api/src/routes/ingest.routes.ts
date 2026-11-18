import express, { Router, type Request, type RequestHandler } from "express";
import { prisma, type Prisma } from "@webhooklab/db";
import { INGEST_METHODS } from "@webhooklab/shared";
import { env } from "../env";
import { AppError, notFound } from "../lib/errors";
import { newDeliveries, writeDeliveries } from "../lib/outbox";
import type { Realtime } from "../realtime";

const allowed = new Set<string>(INGEST_METHODS);

interface ResolvedEndpoint {
  id: string;
  workspaceId: string;
}

const publicIdOf = (req: Request) => {
  const value: unknown = req.params.publicId;
  return typeof value === "string" ? value : "";
};

const endpointOf = (req: Request) => (req as Request & { endpoint: ResolvedEndpoint }).endpoint;

/** Checks method and endpoint state before the body is read. */
const resolveEndpoint: RequestHandler = async (req, res, next) => {
  if (!allowed.has(req.method)) {
    res.setHeader("Allow", INGEST_METHODS.join(", "));
    throw new AppError(405, "METHOD_NOT_ALLOWED", `Method ${req.method} not allowed`);
  }

  const endpoint = await prisma.endpoint.findUnique({
    where: { publicId: publicIdOf(req) },
    select: { id: true, workspaceId: true, active: true, expiresAt: true },
  });
  if (!endpoint) throw notFound("Endpoint not found", "ENDPOINT_NOT_FOUND");
  if (!endpoint.active) throw new AppError(403, "ENDPOINT_INACTIVE", "Endpoint is inactive");
  if (endpoint.expiresAt && endpoint.expiresAt <= new Date()) {
    throw new AppError(410, "ENDPOINT_EXPIRED", "Endpoint has expired");
  }

  (req as Request & { endpoint: ResolvedEndpoint }).endpoint = endpoint;
  next();
};

/**
 * Public webhook capture. Mounted before any body parser so the exact request
 * bytes are stored. `type: () => true` also captures bodies sent without a
 * Content-Type header, which the `"*\/*"` type matcher would skip.
 */
export { publicIdOf };

export function ingestRouter(realtime: Realtime, ingestLimiter: RequestHandler) {
  const router = Router();

  router.all(
    "/in/:publicId",
    ingestLimiter,
    resolveEndpoint,
    express.raw({ type: () => true, limit: env.MAX_REQUEST_SIZE }),
    async (req, res) => {
      const endpoint = endpointOf(req);
      // Copy into a plain ArrayBuffer-backed array (what Prisma's Bytes type expects).
      const rawBody = Buffer.isBuffer(req.body) ? Uint8Array.from(req.body) : new Uint8Array(0);

      // Persist before acknowledging: a 202 means the event is durably stored.
      // The event, one Delivery per active destination and their OutboxEvents
      // commit atomically; Redis is never touched here (the worker's outbox
      // dispatcher publishes the jobs).
      const event = await prisma.$transaction(async (tx) => {
        const created = await tx.incomingEvent.create({
          data: {
            endpointId: endpoint.id,
            workspaceId: endpoint.workspaceId,
            method: req.method,
            headers: req.headers as Prisma.InputJsonObject,
            query: req.query as Prisma.InputJsonObject,
            rawBody,
            contentType: req.get("content-type") ?? null,
            sourceIp: req.ip ?? req.socket.remoteAddress ?? null,
          },
          select: { id: true, endpointId: true, method: true, contentType: true, receivedAt: true },
        });

        const destinations = await tx.destination.findMany({
          where: { workspaceId: endpoint.workspaceId, active: true },
          select: { id: true },
        });
        await writeDeliveries(
          tx,
          newDeliveries(
            created.id,
            endpoint.workspaceId,
            destinations.map((d) => d.id),
            (destinationId) => `${created.id}:${destinationId}`,
          ),
        );
        return created;
      });

      res.status(202).json({ data: { id: event.id, status: "received" } });

      realtime.eventReceived(endpoint.workspaceId, {
        ...event,
        byteSize: rawBody.byteLength,
        receivedAt: event.receivedAt.toISOString(),
      });
    },
  );

  return router;
}
