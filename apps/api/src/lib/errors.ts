export class AppError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = "AppError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const unauthorized = (message = "Authentication required", code = "UNAUTHORIZED") =>
  new AppError(401, code, message);

export const notFound = (message = "Resource not found", code = "NOT_FOUND") =>
  new AppError(404, code, message);

export const conflict = (code: string, message: string) => new AppError(409, code, message);
