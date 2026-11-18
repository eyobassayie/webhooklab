import type { HttpResult } from "./http-client";

export type Outcome =
  | { kind: "success" }
  | { kind: "retry"; reason: string }
  | { kind: "permanent"; reason: string };

/**
 * Retry only what might succeed later: network errors, timeouts, DNS failures,
 * 408, 429 and 5xx. Everything else (SSRF blocks, redirects, other 4xx) is
 * permanent: retrying cannot change the answer.
 */
export function classify(result: HttpResult): Outcome {
  if (result.kind === "error") {
    switch (result.code) {
      case "TIMEOUT":
      case "NETWORK":
      case "DNS_RESOLUTION_FAILED":
        return { kind: "retry", reason: result.message };
      case "SSRF_BLOCKED":
      case "INVALID_URL":
        return { kind: "permanent", reason: result.message };
    }
  }

  const { status } = result;
  if (status >= 200 && status < 300) return { kind: "success" };
  if (status >= 300 && status < 400) {
    return { kind: "permanent", reason: `HTTP ${status}: redirects are not followed` };
  }
  if (status === 408 || status === 429 || status >= 500) return { kind: "retry", reason: `HTTP ${status}` };
  return { kind: "permanent", reason: `HTTP ${status}` };
}

export interface BackoffOptions {
  baseMs: number;
  maxMs: number;
  /** Injectable for tests; must return [0, 1). */
  random?: () => number;
}

/**
 * Exponential backoff with "equal jitter": the n-th retry waits a random time
 * in [cap/2, cap], where cap = min(maxMs, baseMs * 2^(n-1)). Jitter spreads
 * retries from many deliveries; the lower half-bound keeps a real pause.
 *
 * @param failedAttempts attempts already made (1 for the first retry).
 */
export function computeBackoff(failedAttempts: number, { baseMs, maxMs, random = Math.random }: BackoffOptions): number {
  const exponent = Math.max(0, failedAttempts - 1);
  const cap = Math.min(maxMs, baseMs * 2 ** Math.min(exponent, 30));
  const half = cap / 2;
  return Math.round(half + random() * half);
}
