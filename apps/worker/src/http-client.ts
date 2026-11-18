import { request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { request as httpsRequest } from "node:https";
import { MAX_STORED_RESPONSE_BODY } from "@webhooklab/shared";
import { SsrfError, assertAndPinAddress, pinnedLookup, type SsrfOptions } from "@webhooklab/security";

export type HttpErrorCode = "TIMEOUT" | "NETWORK" | "SSRF_BLOCKED" | "INVALID_URL" | "DNS_RESOLUTION_FAILED";

export type HttpResult =
  | { kind: "response"; status: number; headers: Record<string, string>; body: string }
  | { kind: "error"; code: HttpErrorCode; message: string };

/** Only these response headers are stored on DeliveryAttempt. */
export const STORED_RESPONSE_HEADERS = [
  "content-type",
  "content-length",
  "retry-after",
  "location",
  "server",
  "date",
  "x-request-id",
] as const;

/** Stop reading the response after this many bytes; enough for the stored excerpt. */
const MAX_READ_BYTES = MAX_STORED_RESPONSE_BODY * 4;

export interface PostOptions {
  url: string;
  body: Uint8Array;
  headers: Record<string, string>;
  timeoutMs: number;
  ssrf: SsrfOptions;
}

function pickHeaders(headers: IncomingHttpHeaders): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of STORED_RESPONSE_HEADERS) {
    const value = headers[name];
    if (value !== undefined) out[name] = Array.isArray(value) ? value.join(", ") : value;
  }
  return out;
}

/**
 * POSTs to a destination with SSRF protection:
 *  - the URL is validated and its address pinned before connecting, and the
 *    socket uses only that pinned address (no second DNS answer, no rebinding);
 *  - redirects are never followed (node:http doesn't), so a 3xx is returned as-is;
 *  - the whole exchange is bounded by `timeoutMs`, and only a bounded prefix of
 *    the response body is read.
 * Never throws: failures come back as `{ kind: "error" }`.
 */
export async function postWebhook({ url, body, headers, timeoutMs, ssrf }: PostOptions): Promise<HttpResult> {
  let pin;
  try {
    pin = await assertAndPinAddress(url, ssrf);
  } catch (err) {
    if (err instanceof SsrfError) return { kind: "error", code: err.code, message: err.message };
    return { kind: "error", code: "NETWORK", message: (err as Error).message };
  }

  const send = pin.url.protocol === "https:" ? httpsRequest : httpRequest;
  const signal = AbortSignal.timeout(timeoutMs);

  return new Promise<HttpResult>((resolve) => {
    let settled = false;
    const finish = (result: HttpResult) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    const fail = (err: Error) => {
      if (err instanceof SsrfError) return finish({ kind: "error", code: err.code, message: err.message });
      if (signal.aborted) return finish({ kind: "error", code: "TIMEOUT", message: `Timed out after ${timeoutMs}ms` });
      finish({ kind: "error", code: "NETWORK", message: err.message || "Network error" });
    };

    const req = send(
      pin.url,
      {
        method: "POST",
        headers: { ...headers, "content-length": String(body.byteLength) },
        lookup: pinnedLookup(pin),
        agent: false, // fresh connection per attempt: always through the pinned lookup
        signal,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        const done = () =>
          finish({
            kind: "response",
            status: res.statusCode ?? 0,
            headers: pickHeaders(res.headers),
            body: Buffer.concat(chunks).toString("utf8").slice(0, MAX_STORED_RESPONSE_BODY),
          });
        res.on("data", (chunk: Buffer) => {
          if (size >= MAX_READ_BYTES) return;
          chunks.push(chunk);
          size += chunk.length;
          if (size >= MAX_READ_BYTES) {
            done();
            res.destroy();
          }
        });
        res.on("end", done);
        res.on("error", fail);
      },
    );
    req.on("error", fail);
    req.end(body);
  });
}
