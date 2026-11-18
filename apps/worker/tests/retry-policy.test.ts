import { describe, expect, it } from "vitest";
import { classify, computeBackoff } from "../src/retry-policy";
import type { HttpResult } from "../src/http-client";

const response = (status: number): HttpResult => ({ kind: "response", status, headers: {}, body: "" });
const error = (code: Extract<HttpResult, { kind: "error" }>["code"]): HttpResult => ({ kind: "error", code, message: code });

describe("classify", () => {
  it.each([200, 201, 202, 204, 299])("HTTP %i → success", (status) => {
    expect(classify(response(status)).kind).toBe("success");
  });

  it.each([408, 429, 500, 502, 503, 504, 599])("HTTP %i → retry", (status) => {
    expect(classify(response(status)).kind).toBe("retry");
  });

  it.each(["TIMEOUT", "NETWORK", "DNS_RESOLUTION_FAILED"] as const)("%s → retry", (code) => {
    expect(classify(error(code)).kind).toBe("retry");
  });

  it.each([400, 401, 403, 404, 405, 409, 410, 413, 422])("HTTP %i → permanent", (status) => {
    expect(classify(response(status)).kind).toBe("permanent");
  });

  it.each([301, 302, 303, 307, 308])("HTTP %i redirect → permanent (never followed)", (status) => {
    const outcome = classify(response(status));
    expect(outcome).toEqual({ kind: "permanent", reason: `HTTP ${status}: redirects are not followed` });
  });

  it.each(["SSRF_BLOCKED", "INVALID_URL"] as const)("%s → permanent", (code) => {
    expect(classify(error(code)).kind).toBe("permanent");
  });
});

describe("computeBackoff", () => {
  const opts = { baseMs: 5_000, maxMs: 300_000 };

  it("doubles per attempt, with jitter in [cap/2, cap]", () => {
    for (let n = 1; n <= 6; n++) {
      const cap = Math.min(300_000, 5_000 * 2 ** (n - 1));
      expect(computeBackoff(n, { ...opts, random: () => 0 })).toBe(cap / 2);
      expect(computeBackoff(n, { ...opts, random: () => 0.999999 })).toBeCloseTo(cap, -1);
      for (let i = 0; i < 200; i++) {
        const delay = computeBackoff(n, opts);
        expect(delay).toBeGreaterThanOrEqual(cap / 2);
        expect(delay).toBeLessThanOrEqual(cap);
      }
    }
  });

  it("never exceeds the max delay, even for huge attempt counts", () => {
    for (const n of [7, 10, 50, 1000]) {
      expect(computeBackoff(n, { ...opts, random: () => 0.999999 })).toBeLessThanOrEqual(300_000);
      expect(computeBackoff(n, { ...opts, random: () => 0 })).toBe(150_000);
    }
  });

  it("actually jitters", () => {
    const delays = new Set(Array.from({ length: 50 }, () => computeBackoff(3, opts)));
    expect(delays.size).toBeGreaterThan(40);
  });
});
