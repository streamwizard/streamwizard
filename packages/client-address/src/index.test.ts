import { describe, expect, test } from "bun:test";
import { clientAddress, networkOf, nextClientAddress } from "./index";

const PROXY = "10.0.1.7";
const CLOUDFLARE = "172.68.10.20";
const CLOUDFLARE_V6 = "2606:4700:10::1";
const VISITOR = "203.0.113.7";
const OTHER = "198.51.100.9";

const from = (headers: Record<string, string>, peer?: string | null) => clientAddress(new Headers(headers), peer);

describe("clientAddress", () => {
  test("behind Cloudflare it is the visitor Cloudflare names", () => {
    expect(from({ "cf-connecting-ip": VISITOR, "x-forwarded-for": CLOUDFLARE }, PROXY)).toBe(VISITOR);
    expect(from({ "cf-connecting-ip": VISITOR, "x-forwarded-for": CLOUDFLARE_V6 }, PROXY)).toBe(VISITOR);
    expect(from({ "cf-connecting-ip": VISITOR, "x-forwarded-for": `${VISITOR}, ${CLOUDFLARE}` }, PROXY)).toBe(VISITOR);
    // Without the header Cloudflare's own server is all there is.
    expect(from({ "x-forwarded-for": CLOUDFLARE }, PROXY)).toBe(CLOUDFLARE);
  });

  test("outside Cloudflare it is the address the proxy saw, whatever CF-Connecting-IP says", () => {
    expect(from({ "x-forwarded-for": VISITOR }, PROXY)).toBe(VISITOR);
    expect(from({ "cf-connecting-ip": OTHER, "x-forwarded-for": VISITOR }, PROXY)).toBe(VISITOR);
    expect(from({ "cf-connecting-ip": OTHER, "x-forwarded-for": "2001:db8::1" }, PROXY)).toBe("2001:db8::1");
    // Only the entry our proxy wrote counts, not what was in the header before it.
    expect(from({ "cf-connecting-ip": OTHER, "x-forwarded-for": `${CLOUDFLARE}, ${VISITOR}` }, PROXY)).toBe(VISITOR);
  });

  test("a caller that isn't our proxy is its own address, whatever the headers say", () => {
    expect(from({ "cf-connecting-ip": OTHER, "x-forwarded-for": CLOUDFLARE }, VISITOR)).toBe(VISITOR);
  });

  test("a tunnel on our own network passes the visitor on", () => {
    expect(from({ "cf-connecting-ip": VISITOR, "x-forwarded-for": "172.18.0.4" }, PROXY)).toBe(VISITOR);
  });

  test("without a proxy it is the socket's address", () => {
    expect(from({}, "127.0.0.1")).toBe("127.0.0.1");
    expect(from({}, "::ffff:10.0.1.9")).toBe("::ffff:10.0.1.9");
    expect(from({ "x-forwarded-for": "not an address" }, PROXY)).toBe(PROXY);
    expect(from({}, null)).toBe("unknown");
  });

  test("the edges of a Cloudflare range", () => {
    const behind = (edge: string) => from({ "cf-connecting-ip": VISITOR, "x-forwarded-for": edge }, PROXY);
    expect(behind("104.16.0.0")).toBe(VISITOR);
    expect(behind("104.27.255.255")).toBe(VISITOR);
    expect(behind("104.28.0.0")).toBe("104.28.0.0");
    expect(behind("104.15.255.255")).toBe("104.15.255.255");
  });
});

test("in a Next.js app the proxy's X-Forwarded-For stands in for the socket", () => {
  const next = (headers: Record<string, string>) => nextClientAddress(new Headers(headers));
  expect(next({ "cf-connecting-ip": VISITOR, "x-forwarded-for": CLOUDFLARE })).toBe(VISITOR);
  expect(next({ "cf-connecting-ip": OTHER, "x-forwarded-for": VISITOR })).toBe(VISITOR);
  expect(next({ "x-forwarded-for": "::1" })).toBe("::1");
});

describe("networkOf", () => {
  test("an IPv4 address is counted by itself, also inside an IPv6 one", () => {
    expect(networkOf(VISITOR)).toBe(VISITOR);
    expect(networkOf(`::ffff:${VISITOR}`)).toBe(VISITOR);
    expect(networkOf("unknown")).toBe("unknown");
  });

  test.each([
    ["2001:db8:1:2::1", "2001:db8:1:2::/64"],
    ["2001:db8:1:2:ffff:ffff:ffff:ffff", "2001:db8:1:2::/64"],
    ["2001:0DB8:0001:0002:0:0:0:3", "2001:db8:1:2::/64"],
    ["2001:db8:1:3::1", "2001:db8:1:3::/64"],
    ["2001:db8::1", "2001:db8:0:0::/64"],
    ["2001:db8::2:3:4:5:6", "2001:db8:0:2::/64"],
    ["2001:db8:1:2:3:4:5::", "2001:db8:1:2::/64"],
    ["64:ff9b::192.0.2.1", "64:ff9b:0:0::/64"],
    ["2001:db8:1:2:3:4:192.0.2.1", "2001:db8:1:2::/64"],
    ["fe80::1%eth0", "fe80:0:0:0::/64"],
    ["::1", "0:0:0:0::/64"],
    ["::", "0:0:0:0::/64"],
  ])("%s is in %s", (address, network) => {
    expect(networkOf(address)).toBe(network);
  });
});
