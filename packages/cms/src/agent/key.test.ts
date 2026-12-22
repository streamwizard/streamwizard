import { describe, expect, it } from "bun:test";
import { agentKeyId, createAgentKey, hashAgentKey } from "./key";
import { agentKeyStart } from "./key-rules";

describe("agent keys", () => {
  it("can be recognised, and are never the same", () => {
    const [a, b] = [createAgentKey(), createAgentKey()];
    expect(a.key).toMatch(/^swcms_[0-9a-f]{12}_[A-Za-z0-9_-]{43}$/);
    expect(a.key.startsWith(`${agentKeyStart(a.publicId)}_`)).toBe(true);
    expect(a.key).not.toBe(b.key);
    expect(a.publicId).not.toBe(b.publicId);
  });

  it("are stored as a sha256 of the whole key", () => {
    const { key, hash, publicId } = createAgentKey();
    expect(hash).toMatch(/^\\x[0-9a-f]{64}$/);
    expect(hash).toBe(hashAgentKey(key));
    expect(hashAgentKey(key.slice(0, -1))).not.toBe(hash);
    expect(hash).not.toContain(publicId);
  });

  it("give their id, and nothing else does", () => {
    const { key, publicId } = createAgentKey();
    expect(agentKeyId(key)).toBe(publicId);
    for (const wrong of ["", "swcms_", key.slice(0, -1), `${key}a`, ` ${key}`, key.replace("swcms", "swobs"), key.toUpperCase()])
      expect(agentKeyId(wrong)).toBeNull();
  });
});
