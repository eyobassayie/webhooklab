import { createHmac, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";

export interface ReceivedRequest {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

/** A local webhook consumer that records requests and answers with `status`. */
export async function startReceiver(status = 200) {
  const requests: ReceivedRequest[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      requests.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers, body: Buffer.concat(chunks) });
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify({ received: status < 300 }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/webhooks`,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** The consumer-side check from the README: sha256=HMAC(secret, `${ts}.` + rawBody). */
export function verifySignature(req: ReceivedRequest, secret: string): boolean {
  const signature = String(req.headers["x-webhooklab-signature"] ?? "");
  const timestamp = String(req.headers["x-webhooklab-timestamp"] ?? "");
  const match = /^sha256=([0-9a-f]{64})$/.exec(signature);
  if (!match?.[1] || !/^\d+$/.test(timestamp)) return false;
  const expected = createHmac("sha256", secret).update(`${timestamp}.`).update(req.body).digest();
  const given = Buffer.from(match[1], "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}
