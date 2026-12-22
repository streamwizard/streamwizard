import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createCipheriv, randomBytes } from "crypto";
import { decryptToken, encryptToken, needsReencryption, tokenKeyId } from "./crypto";

const LEGACY = randomBytes(32).toString("hex");
const K2 = randomBytes(32).toString("hex");
const K3 = randomBytes(32).toString("hex");
const VARS = ["TOKEN_ENCRYPTION_KEY", "TOKEN_ENCRYPTION_KEYS", "TOKEN_ENCRYPTION_KEY_ID"] as const;

function setEnv(values: Partial<Record<(typeof VARS)[number], string>>) {
  for (const name of VARS) {
    if (values[name] === undefined) delete process.env[name];
    else process.env[name] = values[name];
  }
}

/** A ciphertext exactly as the pre-versioning code wrote it. */
function legacyEncrypt(hexKey: string, plaintext: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(hexKey, "hex"), iv);
  const ciphertext = cipher.update(plaintext, "utf8", "base64") + cipher.final("base64");
  return { ciphertext, iv: iv.toString("base64"), authTag: cipher.getAuthTag().toString("base64") };
}

const saved = Object.fromEntries(VARS.map((n) => [n, process.env[n]]));
beforeEach(() => setEnv({ TOKEN_ENCRYPTION_KEY: LEGACY }));
afterEach(() => setEnv(saved as Record<string, string>));

describe("legacy key only (today's config)", () => {
  test("decrypts ciphertexts written before versioning", () => {
    const old = legacyEncrypt(LEGACY, "oauth-token");
    expect(decryptToken(old.ciphertext, old.iv, old.authTag)).toBe("oauth-token");
  });

  test("writes unprefixed ciphertexts, so older deploys can still read them", () => {
    const enc = encryptToken("secret");
    expect(enc.ciphertext).not.toContain(":");
    expect(tokenKeyId(enc.ciphertext)).toBe("legacy");
    expect(needsReencryption(enc.ciphertext)).toBe(false);
    expect(decryptToken(enc.ciphertext, enc.iv, enc.authTag)).toBe("secret");
  });

  test("tolerates a trailing newline on the key", () => {
    setEnv({ TOKEN_ENCRYPTION_KEY: `${LEGACY}\n` });
    const enc = encryptToken("x");
    expect(decryptToken(enc.ciphertext, enc.iv, enc.authTag)).toBe("x");
  });
});

describe("rotation", () => {
  test("new writes carry the new key id; old rows still decrypt", () => {
    const old = legacyEncrypt(LEGACY, "old-token");
    setEnv({ TOKEN_ENCRYPTION_KEY: LEGACY, TOKEN_ENCRYPTION_KEYS: `k2:${K2}`, TOKEN_ENCRYPTION_KEY_ID: "k2" });

    const enc = encryptToken("new-token");
    expect(enc.ciphertext.startsWith("k2:")).toBe(true);
    expect(decryptToken(enc.ciphertext, enc.iv, enc.authTag)).toBe("new-token");
    expect(decryptToken(old.ciphertext, old.iv, old.authTag)).toBe("old-token");
    expect(needsReencryption(old.ciphertext)).toBe(true);
    expect(needsReencryption(enc.ciphertext)).toBe(false);
  });

  test("adding a key without switching to it changes nothing", () => {
    setEnv({ TOKEN_ENCRYPTION_KEY: LEGACY, TOKEN_ENCRYPTION_KEYS: `k2:${K2}` });
    expect(encryptToken("x").ciphertext).not.toContain(":");
  });

  test("the legacy key can be retired once no row needs it", () => {
    setEnv({ TOKEN_ENCRYPTION_KEYS: `k2:${K2},k3:${K3}`, TOKEN_ENCRYPTION_KEY_ID: "k3" });
    const enc = encryptToken("x");
    expect(tokenKeyId(enc.ciphertext)).toBe("k3");
    expect(decryptToken(enc.ciphertext, enc.iv, enc.authTag)).toBe("x");

    const old = legacyEncrypt(LEGACY, "y");
    expect(() => decryptToken(old.ciphertext, old.iv, old.authTag)).toThrow("Token encryption key legacy is not configured");
  });

  test("a ciphertext moved to another key id fails authentication", () => {
    setEnv({ TOKEN_ENCRYPTION_KEY: LEGACY, TOKEN_ENCRYPTION_KEYS: `k2:${K2}`, TOKEN_ENCRYPTION_KEY_ID: "k2" });
    const enc = encryptToken("x");
    const relabelled = enc.ciphertext.replace(/^k2:/, "");
    expect(() => decryptToken(relabelled, enc.iv, enc.authTag)).toThrow();
  });

  test("errors name the key id, never key material", () => {
    setEnv({ TOKEN_ENCRYPTION_KEY: LEGACY });
    try {
      decryptToken("gone:AAAA", "AAAAAAAAAAAAAAAA", "AAAAAAAAAAAAAAAAAAAAAA==");
      throw new Error("expected a throw");
    } catch (err) {
      const message = (err as Error).message;
      expect(message).toBe("Token encryption key gone is not configured");
      expect(message).not.toContain(LEGACY);
    }
  });
});

describe("config errors", () => {
  test.each([
    [{}, "TOKEN_ENCRYPTION_KEY is not set"],
    [{ TOKEN_ENCRYPTION_KEY: "abcd" }, "TOKEN_ENCRYPTION_KEY must be 32 bytes"],
    [{ TOKEN_ENCRYPTION_KEY: LEGACY, TOKEN_ENCRYPTION_KEY_ID: "k9" }, "TOKEN_ENCRYPTION_KEY_ID k9 is not in TOKEN_ENCRYPTION_KEYS"],
    [{ TOKEN_ENCRYPTION_KEY: LEGACY, TOKEN_ENCRYPTION_KEYS: K2 }, "entries must look like"],
    [{ TOKEN_ENCRYPTION_KEY: LEGACY, TOKEN_ENCRYPTION_KEYS: `legacy:${K2}` }, "entries must look like"],
    [{ TOKEN_ENCRYPTION_KEY: LEGACY, TOKEN_ENCRYPTION_KEYS: `k2:${K2},k2:${K3}` }, "lists key k2 twice"],
    [{ TOKEN_ENCRYPTION_KEY: LEGACY, TOKEN_ENCRYPTION_KEY_ID: "bad id!" }, "Invalid TOKEN_ENCRYPTION_KEY_ID"],
  ])("%j", (values, message) => {
    setEnv(values as Record<string, string>);
    expect(() => encryptToken("x")).toThrow(message);
  });
});
