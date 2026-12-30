import { describe, expect, it } from "bun:test";
import { certificateFingerprintSchema } from "./fingerprint";
import { parsePveHosts } from "./pve-hosts";

const HEX = "0a1b2c3d4e5f6071".repeat(4);
const COLONS = HEX.toUpperCase().match(/../g)!.join(":");
const host = { name: "pve1", url: "https://pve1.example:8006", tokenId: "reader@pve!test", tokenSecret: "TOPSECRET" };

describe("certificateFingerprintSchema", () => {
  it("takes 64 hex digits in any case, with or without colons", () => {
    for (const value of [HEX, HEX.toUpperCase(), COLONS]) expect(certificateFingerprintSchema.parse(value)).toBe(HEX);
  });

  it("refuses anything else", () => {
    const sha1 = COLONS.slice(0, 59);
    for (const value of ["", sha1, HEX.slice(1), `${HEX}00`, `${COLONS}:`, `z${HEX.slice(1)}`, `sha256:${HEX}`]) {
      expect(certificateFingerprintSchema.safeParse(value).success).toBe(false);
    }
  });
});

describe("parsePveHosts", () => {
  it("reads hosts with and without a fingerprint", () => {
    const hosts = parsePveHosts(JSON.stringify([host, { ...host, name: "pve2", fingerprint: COLONS }]));
    expect(hosts.map((h) => h.fingerprint)).toEqual([undefined, HEX]);
  });

  it("refuses a wrong fingerprint and never repeats a value", () => {
    const read = () => parsePveHosts(JSON.stringify([{ ...host, fingerprint: "TOPSECRET" }]));
    expect(read).toThrow("PVE_HOSTS is invalid: 0.fingerprint must be a SHA-256 fingerprint");
    expect(read).not.toThrow("TOPSECRET");
  });
});
