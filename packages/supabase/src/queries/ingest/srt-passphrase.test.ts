import { beforeEach, describe, expect, test } from "bun:test";
import { randomBytes } from "crypto";
import { createAnsweringClient, createTestClient, type TestRow } from "../../lib/test-client";

// Dummy key, set before the crypto module first reads it.
process.env.TOKEN_ENCRYPTION_KEY ??= randomBytes(32).toString("hex");

const { getSrtPassphrasesForUser, readSrtPassphrase, setIngestKeySrtPassphrase } = await import("./srt-passphrase");

const PASSPHRASE = "a-made-up-passphrase";
const NONE = { srt_passphrase_ciphertext: null, srt_passphrase_iv: null, srt_passphrase_tag: null };

let keys: TestRow[];
beforeEach(() => {
  keys = [
    { id: "key-1", user_id: "u1", ...NONE },
    { id: "key-2", user_id: "u1", ...NONE },
    { id: "other", user_id: "u2", ...NONE },
  ];
});
const client = () => createTestClient({ ingest_stream_keys: keys });

describe("setIngestKeySrtPassphrase", () => {
  test("stores it encrypted and reads it back", async () => {
    expect(await setIngestKeySrtPassphrase(client(), "key-1", "u1", PASSPHRASE)).toBe(true);
    expect(JSON.stringify(keys)).not.toContain(PASSPHRASE);
    expect(readSrtPassphrase(keys[0] as never)).toBe(PASSPHRASE);
    expect(keys[1]).toMatchObject(NONE);
  });

  test("null takes it off", async () => {
    await setIngestKeySrtPassphrase(client(), "key-1", "u1", PASSPHRASE);
    expect(await setIngestKeySrtPassphrase(client(), "key-1", "u1", null)).toBe(true);
    expect(keys[0]).toMatchObject(NONE);
    expect(readSrtPassphrase(keys[0] as never)).toBeNull();
  });

  test("false for a key that isn't the user's, which stays as it is", async () => {
    expect(await setIngestKeySrtPassphrase(client(), "other", "u1", PASSPHRASE)).toBe(false);
    expect(keys[2]).toMatchObject(NONE);
  });

  test("refuses what the SRT library would refuse, without repeating it", async () => {
    for (const wrong of ["short-one", "x".repeat(80), "with a space in it", "with-an-accent-é"]) {
      const failed = (await setIngestKeySrtPassphrase(client(), "key-1", "u1", wrong).catch((e: unknown) => e)) as Error;
      expect(failed).toBeInstanceOf(Error);
      expect(failed.message).not.toContain(wrong);
    }
    expect(keys[0]).toMatchObject(NONE);
    for (const right of ["x".repeat(10), "x".repeat(79)]) {
      expect(await setIngestKeySrtPassphrase(client(), "key-1", "u1", right)).toBe(true);
    }
  });

  test("a failed write throws with the code and nothing of the row", async () => {
    const error = { code: "23514", message: "violates check constraint", details: "Failing row contains (key-1, u1)" };
    const failed = await setIngestKeySrtPassphrase(createAnsweringClient([{ error }]).client, "key-1", "u1", PASSPHRASE).catch(
      (e: unknown) => e,
    );
    expect(failed).toMatchObject({ code: "23514", message: "Database error 23514" });
    expect(failed).not.toHaveProperty("details");
  });
});

describe("getSrtPassphrasesForUser", () => {
  test("the user's passphrases by key id; keys without one are left out", async () => {
    await setIngestKeySrtPassphrase(client(), "key-2", "u1", PASSPHRASE);
    await setIngestKeySrtPassphrase(client(), "other", "u2", "someone-elses-passphrase");
    expect(await getSrtPassphrasesForUser(client(), "u1")).toEqual(new Map([["key-2", PASSPHRASE]]));
  });

  test("throws for one that can't be decrypted, so the key never looks like one without", async () => {
    await setIngestKeySrtPassphrase(client(), "key-1", "u1", PASSPHRASE);
    keys[0]!.srt_passphrase_tag = randomBytes(16).toString("base64");
    await expect(getSrtPassphrasesForUser(client(), "u1")).rejects.toThrow();
  });

  test("none on a database without the columns", async () => {
    const old = createAnsweringClient([{ error: { code: "42703" } }]);
    expect(await getSrtPassphrasesForUser(old.client, "u1")).toEqual(new Map());
  });
});
