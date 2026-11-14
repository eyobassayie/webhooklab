import type { LookupAddress, LookupOptions } from "node:dns";
import { promises as dns } from "node:dns";
import { isIP, type LookupFunction } from "node:net";
import { classifyIp } from "./ip";

export type SsrfErrorCode = "SSRF_BLOCKED" | "INVALID_URL" | "DNS_RESOLUTION_FAILED";

export class SsrfError extends Error {
  readonly code: SsrfErrorCode;
  constructor(code: SsrfErrorCode, message: string) {
    super(message);
    this.name = "SsrfError";
    this.code = code;
  }
}

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}

/** Resolves a hostname to every address it maps to. Injectable for tests. */
export type Resolver = (hostname: string) => Promise<ResolvedAddress[]>;

export const systemResolver: Resolver = async (hostname) => {
  const results = await dns.lookup(hostname, { all: true, verbatim: true });
  return results.map((r) => ({ address: r.address, family: r.family === 6 ? 6 : 4 }));
};

export interface SsrfOptions {
  /**
   * Local-demo override (ALLOW_PRIVATE_DESTINATIONS). Permits private and
   * loopback ranges only; unspecified, link-local (cloud metadata), multicast
   * and other reserved ranges stay blocked regardless.
   */
  allowPrivate?: boolean;
  resolver?: Resolver;
}

const blocked = (message: string) => new SsrfError("SSRF_BLOCKED", message);

function assertAllowedIp(ip: string, options: SsrfOptions, via?: string): void {
  const c = classifyIp(ip);
  if (c.public) return;
  if (options.allowPrivate && (c.category === "private" || c.category === "loopback")) return;
  // Name the range but not the resolved IP, so this isn't a DNS oracle for internal names.
  const subject = via ? `Destination host ${via} resolves to` : `Destination address is`;
  throw blocked(`${subject} a non-public address (${c.range})`);
}

const stripBrackets = (host: string) => (host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host);

/** Validates a host (IP literal or name) and returns every address it may connect to. */
export async function resolveAndValidateHost(host: string, options: SsrfOptions = {}): Promise<ResolvedAddress[]> {
  const hostname = stripBrackets(host).toLowerCase().replace(/\.$/, "");
  if (!hostname) throw new SsrfError("INVALID_URL", "Destination URL has no host");

  const family = isIP(hostname);
  if (family) {
    assertAllowedIp(hostname, options);
    return [{ address: hostname, family: family as 4 | 6 }];
  }

  // Never resolves anywhere but loopback (RFC 6761), whatever the resolver says.
  if (hostname === "localhost" || hostname.endsWith(".localhost")) {
    if (options.allowPrivate) return [{ address: "127.0.0.1", family: 4 }];
    throw blocked(`Destination host ${hostname} is a loopback name`);
  }

  let addresses: ResolvedAddress[];
  try {
    addresses = await (options.resolver ?? systemResolver)(hostname);
  } catch {
    throw new SsrfError("DNS_RESOLUTION_FAILED", `Could not resolve destination host ${hostname}`);
  }
  if (addresses.length === 0) {
    throw new SsrfError("DNS_RESOLUTION_FAILED", `Destination host ${hostname} has no addresses`);
  }
  // Every address must pass: a client may pick any of them.
  for (const a of addresses) assertAllowedIp(a.address, options, hostname);
  return addresses;
}

/**
 * Full destination check: http(s) only, no embedded credentials, and every
 * address the host resolves to must be public.
 */
export async function validateDestinationUrl(rawUrl: string, options: SsrfOptions = {}) {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new SsrfError("INVALID_URL", "Destination URL is not a valid URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw blocked(`Protocol ${url.protocol} is not allowed; use http or https`);
  }
  if (url.username || url.password) {
    throw blocked("Destination URL must not contain credentials");
  }
  // WHATWG URL parsing has already normalized exotic IPv4 forms
  // (2130706433, 0x7f.1, 127.1) and IPv6 spellings, so checks see the real address.
  const addresses = await resolveAndValidateHost(url.hostname, options);
  return { url, addresses };
}

export interface PinnedDestination {
  url: URL;
  hostname: string;
  address: string;
  family: 4 | 6;
}

/** Validates the URL and picks the address the connection must use. */
export async function assertAndPinAddress(rawUrl: string, options: SsrfOptions = {}): Promise<PinnedDestination> {
  const { url, addresses } = await validateDestinationUrl(rawUrl, options);
  const pinned = addresses[0]!;
  return { url, hostname: stripBrackets(url.hostname), address: pinned.address, family: pinned.family };
}

type LookupCallback = Parameters<LookupFunction>[2];

function answer(options: LookupOptions, addresses: ResolvedAddress[], callback: LookupCallback) {
  if (options.all) {
    callback(null, addresses.map((a): LookupAddress => ({ address: a.address, family: a.family })));
    return;
  }
  const wanted = options.family === 4 || options.family === 6 ? options.family : undefined;
  const match = wanted ? addresses.find((a) => a.family === wanted) : addresses[0];
  if (!match) {
    callback(new SsrfError("DNS_RESOLUTION_FAILED", `No IPv${wanted} address available`), "", 0);
    return;
  }
  callback(null, match.address, match.family);
}

/**
 * `lookup` for http.request / an Agent / undici's connect options that always
 * returns the pinned, already-validated address, without asking DNS again. A
 * rebinding DNS server cannot swap the address between check and connect.
 */
export function pinnedLookup(pin: PinnedDestination): LookupFunction {
  return (hostname, options, callback) => {
    if (stripBrackets(hostname).toLowerCase() !== pin.hostname.toLowerCase()) {
      callback(blocked(`Connection to unexpected host ${hostname}`), "", 0);
      return;
    }
    answer(options, [{ address: pin.address, family: pin.family }], callback);
  };
}

/**
 * `lookup` that resolves at connect time and validates what it resolved; the
 * socket connects to exactly the addresses that passed. Use when there is no
 * prior pin (e.g. a shared Agent). Note Node skips `lookup` for IP-literal
 * hosts, so literal URLs must still go through validateDestinationUrl first.
 */
export function createSafeLookup(options: SsrfOptions = {}): LookupFunction {
  return (hostname, lookupOptions, callback) => {
    resolveAndValidateHost(hostname, options).then(
      (addresses) => answer(lookupOptions, addresses, callback),
      (err: SsrfError) => callback(err, "", 0),
    );
  };
}

