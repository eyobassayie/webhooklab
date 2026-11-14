import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  SsrfError,
  assertAndPinAddress,
  classifyIp,
  createSafeLookup,
  pinnedLookup,
  validateDestinationUrl,
  type Resolver,
} from "../src";

/** Mock DNS: hostname → addresses. Unknown names fail like ENOTFOUND. */
function mockResolver(table: Record<string, string[]>): Resolver {
  return vi.fn(async (hostname: string) => {
    const ips = table[hostname];
    if (!ips) throw Object.assign(new Error(`ENOTFOUND ${hostname}`), { code: "ENOTFOUND" });
    return ips.map((address) => ({ address, family: address.includes(":") ? (6 as const) : (4 as const) }));
  });
}

const PUBLIC_V4 = "93.184.215.14";
const resolver = mockResolver({
  "example.com": [PUBLIC_V4, "2606:2800:21f:cb07:6820:80da:af6b:8b2c"],
  "evil-loopback.example": ["127.0.0.1"],
  "evil-private.example": ["10.0.0.5"],
  "evil-mixed.example": [PUBLIC_V4, "10.0.0.5"],
  "evil-metadata.example": ["169.254.169.254"],
  "evil-v6.example": ["::ffff:127.0.0.1"],
});

async function expectBlocked(url: string, code = "SSRF_BLOCKED", opts = {}) {
  const err = await validateDestinationUrl(url, { resolver, ...opts }).catch((e: unknown) => e);
  expect(err, url).toBeInstanceOf(SsrfError);
  expect((err as SsrfError).code, url).toBe(code);
}

describe("validateDestinationUrl", () => {
  it.each([
    "http://localhost/",
    "http://LOCALHOST:8080/x",
    "http://api.localhost/",
    "http://127.0.0.1/",
    "http://169.254.169.254/latest/meta-data/",
    "http://10.0.0.1/",
    "http://172.16.0.1/",
    "http://192.168.1.1/",
    "http://100.64.0.1/",
    "http://0.0.0.0/",
    "http://[::1]/",
    "http://[::]/",
    "http://[fe80::1]/",
    "http://[::ffff:127.0.0.1]/",
    "http://[::ffff:169.254.169.254]/",
    "http://[::ffff:7f00:1]/",
    "http://[0:0:0:0:0:ffff:a00:1]/",
    "http://[fc00::1]/",
    "http://[fd12:3456::1]/",
    "http://[ff02::1]/",
    "http://[::127.0.0.1]/",
    "http://[64:ff9b::a9fe:a9fe]/",
    "http://[2002:7f00:1::1]/",
    "http://[2001:db8::1]/",
    // Alternative IPv4 spellings the URL parser normalizes to 127.0.0.1 / 10.0.0.1
    "http://2130706433/",
    "http://0x7f000001/",
    "http://127.1/",
    "http://0177.0.0.1/",
    "http://10.1/",
    "http://224.0.0.1/",
    "http://255.255.255.255/",
    "http://198.18.0.1/",
    "http://192.0.2.1/",
    "file:///etc/passwd",
    "ftp://example.com/",
    "gopher://example.com/",
    "http://user:pass@example.com/",
    "http://user@example.com/",
  ])("blocks %s", async (url) => {
    await expectBlocked(url);
  });

  it.each([
    "http://evil-loopback.example/",
    "http://evil-private.example/",
    "http://evil-metadata.example/",
    "http://evil-v6.example/",
  ])("blocks a public name that resolves to a non-public IP: %s", async (url) => {
    await expectBlocked(url);
  });

  it("blocks when ANY resolved address is non-public", async () => {
    await expectBlocked("https://evil-mixed.example/hook");
  });

  it("does not reveal the resolved private IP in the error", async () => {
    const err = (await validateDestinationUrl("http://evil-private.example/", { resolver }).catch((e) => e)) as SsrfError;
    expect(err.message).toContain("10.0.0.0/8");
    expect(err.message).not.toContain("10.0.0.5");
  });

  it("reports unresolvable hosts and invalid URLs distinctly", async () => {
    await expectBlocked("https://does-not-exist.example/", "DNS_RESOLUTION_FAILED");
    await expectBlocked("not a url", "INVALID_URL");
  });

  it.each([
    "https://example.com/webhooks",
    "http://example.com:8443/x?y=1",
    "https://8.8.8.8/",
    "https://[2606:4700:4700::1111]/",
    "https://[::ffff:8.8.8.8]/",
    "https://[64:ff9b::808:808]/",
    "https://172.32.0.1/",
    "https://100.128.0.1/",
  ])("allows public destination %s", async (url) => {
    const { addresses } = await validateDestinationUrl(url, { resolver });
    expect(addresses.length).toBeGreaterThan(0);
  });

  it("uses dns.lookup({ all: true }) semantics: checks every address", async () => {
    const { addresses } = await validateDestinationUrl("https://example.com/", { resolver });
    expect(addresses.map((a) => a.address)).toEqual([PUBLIC_V4, "2606:2800:21f:cb07:6820:80da:af6b:8b2c"]);
  });

  describe("allowPrivate (local demo override)", () => {
    it("permits private and loopback ranges", async () => {
      for (const url of ["http://127.0.0.1:3000/", "http://localhost/", "http://10.0.0.1/", "http://[::1]/", "http://evil-private.example/"]) {
        await expect(validateDestinationUrl(url, { resolver, allowPrivate: true }), url).resolves.toBeDefined();
      }
    });

    it("still blocks metadata, unspecified, multicast, bad protocols and credentials", async () => {
      for (const url of [
        "http://169.254.169.254/",
        "http://[::ffff:169.254.169.254]/",
        "http://0.0.0.0/",
        "http://[fe80::1]/",
        "http://224.0.0.1/",
        "file:///etc/passwd",
        "http://u:p@10.0.0.1/",
      ]) {
        await expectBlocked(url, "SSRF_BLOCKED", { allowPrivate: true });
      }
    });
  });
});

describe("classifyIp boundaries", () => {
  it.each([
    ["9.255.255.255", true],
    ["10.0.0.0", false],
    ["10.255.255.255", false],
    ["11.0.0.0", true],
    ["100.63.255.255", true],
    ["100.64.0.0", false],
    ["100.127.255.255", false],
    ["172.15.255.255", true],
    ["172.31.255.255", false],
    ["192.167.255.255", true],
    ["198.17.255.255", true],
    ["198.19.255.255", false],
    ["198.20.0.0", true],
    ["223.255.255.255", true],
    ["fbff:ffff::1", false],
    ["2001:4860:4860::8888", true],
    ["not-an-ip", false],
  ])("%s → public=%s", (ip, expected) => {
    expect(classifyIp(ip).public).toBe(expected);
  });
});

describe("DNS pinning", () => {
  it("assertAndPinAddress returns the validated IP, and pinnedLookup never re-queries DNS (rebinding)", async () => {
    // First answer is public; any later answer would be loopback (classic rebinding).
    let calls = 0;
    const rebinding: Resolver = async () => {
      calls++;
      return [{ address: calls === 1 ? PUBLIC_V4 : "127.0.0.1", family: 4 }];
    };

    const pin = await assertAndPinAddress("https://rebind.example/hook", { resolver: rebinding });
    expect(pin).toMatchObject({ hostname: "rebind.example", address: PUBLIC_V4, family: 4 });

    const lookup = pinnedLookup(pin);
    const single = await new Promise<[string, number]>((resolve, reject) =>
      lookup("rebind.example", {}, (err, address, family) => (err ? reject(err) : resolve([address as string, family!]))),
    );
    expect(single).toEqual([PUBLIC_V4, 4]);

    const all = await new Promise((resolve, reject) =>
      lookup("rebind.example", { all: true }, (err, addresses) => (err ? reject(err) : resolve(addresses))),
    );
    expect(all).toEqual([{ address: PUBLIC_V4, family: 4 }]);
    expect(calls).toBe(1);
  });

  it("pinnedLookup refuses hostnames other than the pinned one", async () => {
    const pin = await assertAndPinAddress("https://example.com/", { resolver });
    const err = await new Promise((resolve) => pinnedLookup(pin)("other.example", {}, (e) => resolve(e)));
    expect(err).toBeInstanceOf(SsrfError);
  });

  it("assertAndPinAddress rejects a rebinding answer at validation time", async () => {
    await expect(assertAndPinAddress("http://evil-loopback.example/", { resolver })).rejects.toMatchObject({
      code: "SSRF_BLOCKED",
    });
  });

  describe("against a real local HTTP server", () => {
    let server: Server;
    let port: number;
    const hits: string[] = [];

    beforeAll(async () => {
      server = createServer((req, res) => {
        hits.push(req.headers.host ?? "");
        res.end("reached");
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      port = (server.address() as AddressInfo).port;
    });
    afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

    const get = (url: string, lookup: ReturnType<typeof createSafeLookup>) =>
      new Promise<string>((resolve, reject) => {
        request(url, { lookup }, (res) => {
          let body = "";
          res.on("data", (c: Buffer) => (body += c));
          res.on("end", () => resolve(body));
        })
          .on("error", reject)
          .end();
      });

    it("createSafeLookup blocks the socket when the name resolves to loopback at connect time", async () => {
      const before = hits.length;
      const lookup = createSafeLookup({ resolver: mockResolver({ "rebind.test": ["127.0.0.1"] }) });
      await expect(get(`http://rebind.test:${port}/`, lookup)).rejects.toMatchObject({ code: "SSRF_BLOCKED" });
      expect(hits.length).toBe(before); // nothing reached the server
    });

    it("the socket connects to exactly the pinned address", async () => {
      // `pinned.test` does not exist in real DNS; only the pin can make this connect.
      const pin = await assertAndPinAddress(`http://pinned.test:${port}/`, {
        resolver: mockResolver({ "pinned.test": ["127.0.0.1"] }),
        allowPrivate: true,
      });
      expect(await get(`http://pinned.test:${port}/`, pinnedLookup(pin))).toBe("reached");
      expect(hits.at(-1)).toBe(`pinned.test:${port}`);
    });
  });
});
