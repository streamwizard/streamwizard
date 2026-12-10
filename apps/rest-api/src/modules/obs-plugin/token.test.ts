import { describe, expect, it } from "bun:test";
import { createHash } from "crypto";
import { hashPluginToken, newPluginToken, readPluginToken } from "@/modules/obs-plugin/token";

describe("plugin tokens", () => {
  it("a new token is swlp_ plus 32 random bytes as unpadded base64url", () => {
    const token = newPluginToken();
    expect(token).toMatch(/^swlp_[A-Za-z0-9_-]{43}$/);
    expect(token).toHaveLength(48);
    expect(Buffer.from(token.slice(5), "base64url")).toHaveLength(32);
    expect(new Set(Array.from({ length: 1000 }, newPluginToken)).size).toBe(1000);
  });

  it("is stored as its SHA-256 in lowercase hex", () => {
    const token = newPluginToken();
    expect(hashPluginToken(token)).toBe(createHash("sha256").update(token).digest("hex"));
    expect(hashPluginToken(token)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("is read from a Bearer header only when it is well-formed", () => {
    const token = newPluginToken();
    expect(readPluginToken(`Bearer ${token}`)).toBe(token);
    for (const bad of [
      undefined,
      null,
      "",
      token,
      `bearer ${token}`,
      `Basic ${token}`,
      `Bearer  ${token}`,
      `Bearer ${token} `,
      `Bearer ${token}\n`,
      `Bearer ${token}A`,
      `Bearer ${token.slice(0, -1)}`,
      `Bearer ${token.slice(0, -1)}+`,
      `Bearer ${token.slice(0, -1)}=`,
      `Bearer SWLP_${token.slice(5)}`,
      `Bearer ${token.slice(5)}`,
    ]) {
      expect(readPluginToken(bad)).toBeNull();
    }
  });
});
