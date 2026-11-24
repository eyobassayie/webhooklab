import type { Paginated } from "./types";

/** Empty = same origin (dev/preview proxy or a reverse proxy in production). */
export const API_BASE = (import.meta.env.VITE_API_BASE_URL ?? "").replace(/\/$/, "");

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }

  /** Field → message map from a VALIDATION_ERROR response. */
  fieldErrors(): Record<string, string> {
    if (this.code !== "VALIDATION_ERROR" || !Array.isArray(this.details)) return {};
    const out: Record<string, string> = {};
    for (const d of this.details as { path?: string; message?: string }[]) {
      if (d.path && d.message && !out[d.path]) out[d.path] = d.message;
    }
    return out;
  }
}

let workspaceId: string | null = null;
let onSessionExpired: (() => void) | null = null;
let refreshing: Promise<boolean> | null = null;

/** The workspace sent as x-workspace-id on every request. */
export function setActiveWorkspace(id: string | null) {
  workspaceId = id;
}

export function setSessionExpiredHandler(handler: (() => void) | null) {
  onSessionExpired = handler;
}

/**
 * Rotates the refresh token (HttpOnly cookie) for a new access token. Concurrent
 * callers share one request, so a burst of 401s triggers a single rotation;
 * parallel rotations would look like token reuse and revoke the session.
 */
export function refreshSession(): Promise<boolean> {
  refreshing ??= fetch(`${API_BASE}/api/v1/auth/refresh`, { method: "POST", credentials: "include" })
    .then((res) => res.ok)
    .catch(() => false)
    .finally(() => {
      refreshing = null;
    });
  return refreshing;
}

type QueryValue = string | number | boolean | undefined | null;

interface RequestOptions {
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  body?: unknown;
  query?: Record<string, QueryValue>;
  /** Don't attempt a token refresh on 401 (login/register: 401 means bad credentials). */
  noRefresh?: boolean;
  signal?: AbortSignal;
}

function buildUrl(path: string, query?: Record<string, QueryValue>) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined && value !== null && value !== "") params.set(key, String(value));
  }
  const qs = params.toString();
  return `${API_BASE}/api/v1${path}${qs ? `?${qs}` : ""}`;
}

export async function request<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const send = () => {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (opts.body !== undefined) headers["Content-Type"] = "application/json";
    if (workspaceId) headers["x-workspace-id"] = workspaceId;
    return fetch(buildUrl(path, opts.query), {
      method: opts.method ?? "GET",
      credentials: "include",
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      signal: opts.signal,
    });
  };

  let res = await send();
  if (res.status === 401 && !opts.noRefresh) {
    // Access token expired: refresh transparently and replay the request once.
    if (await refreshSession()) res = await send();
    if (res.status === 401) onSessionExpired?.();
  }

  if (res.status === 204) return undefined as T;
  const json: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const err = (json as { error?: { code?: string; message?: string; details?: unknown } } | null)?.error;
    throw new ApiError(res.status, err?.code ?? "HTTP_ERROR", err?.message ?? `Request failed (${res.status})`, err?.details);
  }
  return json as T;
}

export const api = {
  get: <T>(path: string, query?: Record<string, QueryValue>) =>
    request<{ data: T }>(path, { query }).then((r) => r.data),
  list: <T>(path: string, query?: Record<string, QueryValue>) => request<Paginated<T>>(path, { query }),
  post: <T>(path: string, body?: unknown, opts: Pick<RequestOptions, "noRefresh"> = {}) =>
    request<{ data: T }>(path, { method: "POST", body, ...opts }).then((r) => r?.data),
  patch: <T>(path: string, body: unknown) => request<{ data: T }>(path, { method: "PATCH", body }).then((r) => r.data),
  delete: (path: string) => request<void>(path, { method: "DELETE" }),
};

export const errorMessage = (err: unknown) =>
  err instanceof ApiError ? err.message : err instanceof Error ? err.message : "Something went wrong";
