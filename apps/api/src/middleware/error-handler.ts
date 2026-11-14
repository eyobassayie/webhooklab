import type { ErrorRequestHandler, RequestHandler } from "express";
import { ZodError } from "zod";
import { Prisma } from "@webhooklab/db";
import { SsrfError } from "@webhooklab/security";
import { AppError, notFound } from "../lib/errors";

interface ErrorBody {
  code: string;
  message: string;
  details?: unknown;
}

function isHttpError(err: unknown): err is { status: number; type?: string; expose?: boolean; message: string } {
  return typeof err === "object" && err !== null && typeof (err as { status?: unknown }).status === "number";
}

function toError(err: unknown): { status: number; body: ErrorBody } {
  if (err instanceof AppError) {
    return { status: err.status, body: { code: err.code, message: err.message, details: err.details } };
  }

  if (err instanceof ZodError) {
    return {
      status: 400,
      body: {
        code: "VALIDATION_ERROR",
        message: "Request validation failed",
        details: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      },
    };
  }

  if (err instanceof SsrfError) {
    return { status: 400, body: { code: err.code, message: err.message } };
  }

  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    switch (err.code) {
      case "P2002":
        return { status: 409, body: { code: "CONFLICT", message: "Resource already exists" } };
      case "P2025":
        return { status: 404, body: { code: "NOT_FOUND", message: "Resource not found" } };
      case "P2003":
        return { status: 409, body: { code: "CONFLICT", message: "Related resource constraint failed" } };
    }
  }

  // body-parser / http-errors (invalid JSON, payload too large, ...)
  if (isHttpError(err) && err.status >= 400 && err.status < 500) {
    if (err.type === "entity.too.large") {
      return { status: 413, body: { code: "PAYLOAD_TOO_LARGE", message: "Request body too large" } };
    }
    if (err.type === "entity.parse.failed") {
      return { status: 400, body: { code: "INVALID_JSON", message: "Malformed JSON body" } };
    }
    return { status: err.status, body: { code: "BAD_REQUEST", message: err.expose ? err.message : "Bad request" } };
  }

  return { status: 500, body: { code: "INTERNAL_ERROR", message: "Internal server error" } };
}

export const notFoundHandler: RequestHandler = (req) => {
  throw notFound(`Route ${req.method} ${req.path} not found`, "ROUTE_NOT_FOUND");
};

export const errorHandler: ErrorRequestHandler = (err, req, res, next) => {
  if (res.headersSent) return next(err);

  const { status, body } = toError(err);
  if (status >= 500) req.log.error({ err }, "unhandled error");
  else req.log.debug({ err: { code: body.code, message: body.message } }, "request failed");

  res.status(status).json({ error: body });
};
