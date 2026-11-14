import { isIPv4, isIPv6 } from "node:net";

/**
 * Why an address is not public. `private` and `loopback` may be allowed by the
 * local-demo override; `reserved` (unspecified, link-local / cloud metadata,
 * multicast, documentation, benchmarking, ...) never is.
 */
export type IpCategory = "private" | "loopback" | "reserved";

export type IpClassification =
  | { public: true }
  | { public: false; category: IpCategory; range: string };

type V4Range = [base: string, bits: number, category: IpCategory, label: string];

const V4_RANGES: V4Range[] = [
  ["0.0.0.0", 8, "reserved", "0.0.0.0/8 (this network)"],
  ["10.0.0.0", 8, "private", "10.0.0.0/8 (private)"],
  ["100.64.0.0", 10, "private", "100.64.0.0/10 (carrier-grade NAT)"],
  ["127.0.0.0", 8, "loopback", "127.0.0.0/8 (loopback)"],
  ["169.254.0.0", 16, "reserved", "169.254.0.0/16 (link-local / cloud metadata)"],
  ["172.16.0.0", 12, "private", "172.16.0.0/12 (private)"],
  ["192.0.0.0", 24, "reserved", "192.0.0.0/24 (IETF protocol assignments)"],
  ["192.0.2.0", 24, "reserved", "192.0.2.0/24 (documentation)"],
  ["192.88.99.0", 24, "reserved", "192.88.99.0/24 (6to4 relay)"],
  ["192.168.0.0", 16, "private", "192.168.0.0/16 (private)"],
  ["198.18.0.0", 15, "reserved", "198.18.0.0/15 (benchmarking)"],
  ["198.51.100.0", 24, "reserved", "198.51.100.0/24 (documentation)"],
  ["203.0.113.0", 24, "reserved", "203.0.113.0/24 (documentation)"],
  ["224.0.0.0", 4, "reserved", "224.0.0.0/4 (multicast)"],
  ["240.0.0.0", 4, "reserved", "240.0.0.0/4 (reserved, incl. broadcast)"],
];

function v4ToInt(ip: string): number {
  return ip.split(".").reduce((acc, octet) => ((acc << 8) | Number(octet)) >>> 0, 0);
}

const v4Mask = (bits: number) => (bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0);

const V4_TABLE = V4_RANGES.map(([base, bits, category, range]) => ({
  base: v4ToInt(base),
  mask: v4Mask(bits),
  category,
  range,
}));

function classifyV4Int(value: number): IpClassification {
  for (const r of V4_TABLE) {
    if (((value & r.mask) >>> 0) === r.base) return { public: false, category: r.category, range: r.range };
  }
  return { public: true };
}

/** Expands any valid IPv6 text form (incl. `::`, embedded IPv4, zone ids) to 8 hextets. */
export function parseIPv6(input: string): number[] | null {
  let s = input.split("%")[0] ?? "";
  if (!isIPv6(s)) return null;

  const lastColon = s.lastIndexOf(":");
  const tail = s.slice(lastColon + 1);
  if (tail.includes(".")) {
    if (!isIPv4(tail)) return null;
    const v = v4ToInt(tail);
    s = `${s.slice(0, lastColon + 1)}${(v >>> 16).toString(16)}:${(v & 0xffff).toString(16)}`;
  }

  const halves = s.split("::");
  const head = halves[0] ? halves[0].split(":") : [];
  const rest = halves.length > 1 && halves[1] ? halves[1].split(":") : [];
  const fill = halves.length > 1 ? 8 - head.length - rest.length : 0;
  const groups = [...head, ...Array<string>(fill).fill("0"), ...rest];
  if (groups.length !== 8) return null;
  return groups.map((g) => parseInt(g, 16));
}

const toBig = (h: number[]) => h.reduce((acc, x) => (acc << 16n) | BigInt(x), 0n);

function inV6(value: bigint, prefix: string, bits: number): boolean {
  const base = toBig(parseIPv6(prefix)!);
  const shift = BigInt(128 - bits);
  return value >> shift === base >> shift;
}

function embeddedV4(h: number[], hiIndex: number): number {
  return (((h[hiIndex] ?? 0) << 16) | (h[hiIndex + 1] ?? 0)) >>> 0;
}

function withPrefix(c: IpClassification, prefix: string): IpClassification {
  return c.public ? c : { ...c, range: `${prefix} → ${c.range}` };
}

function classifyV6(h: number[]): IpClassification {
  const v = toBig(h);

  // IPv4-mapped (::ffff:a.b.c.d): judged by the IPv4 address it reaches.
  if (inV6(v, "::ffff:0:0", 96)) return withPrefix(classifyV4Int(embeddedV4(h, 6)), "IPv4-mapped");
  if (v === 0n) return { public: false, category: "reserved", range: ":: (unspecified)" };
  if (v === 1n) return { public: false, category: "loopback", range: "::1 (loopback)" };
  // NAT64 well-known prefix: also judged by the embedded IPv4 address.
  if (inV6(v, "64:ff9b::", 96)) return withPrefix(classifyV4Int(embeddedV4(h, 6)), "NAT64");
  if (inV6(v, "fc00::", 7)) return { public: false, category: "private", range: "fc00::/7 (unique local)" };
  if (inV6(v, "fe80::", 10)) return { public: false, category: "reserved", range: "fe80::/10 (link-local)" };
  if (inV6(v, "ff00::", 8)) return { public: false, category: "reserved", range: "ff00::/8 (multicast)" };
  // Everything else outside global unicast (IPv4-compatible ::/96, discard-only, site-local, ...).
  if (!inV6(v, "2000::", 3)) return { public: false, category: "reserved", range: "outside 2000::/3 (not global unicast)" };
  if (inV6(v, "2001:db8::", 32)) return { public: false, category: "reserved", range: "2001:db8::/32 (documentation)" };
  if (inV6(v, "3fff::", 20)) return { public: false, category: "reserved", range: "3fff::/20 (documentation)" };
  if (inV6(v, "2001::", 23)) return { public: false, category: "reserved", range: "2001::/23 (IETF protocol assignments, incl. Teredo)" };
  // 6to4: the IPv4 address is embedded in bits 16-47.
  if (inV6(v, "2002::", 16)) return withPrefix(classifyV4Int(embeddedV4(h, 1)), "6to4");
  return { public: true };
}

/** Classifies an IP literal. Anything unparseable is treated as non-public. */
export function classifyIp(ip: string): IpClassification {
  if (isIPv4(ip)) return classifyV4Int(v4ToInt(ip));
  const h = parseIPv6(ip);
  if (h) return classifyV6(h);
  return { public: false, category: "reserved", range: "unparseable address" };
}

export const isPublicIp = (ip: string) => classifyIp(ip).public;
