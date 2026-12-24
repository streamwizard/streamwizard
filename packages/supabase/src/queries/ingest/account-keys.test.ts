import { describe, expect, test } from "bun:test";
import { randomBytes } from "crypto";
import { createAnsweringClient, createTestClient } from "../../lib/test-client";

// Dummy key, set before the crypto module first reads it.
process.env.TOKEN_ENCRYPTION_KEY ??= randomBytes(32).toString("hex");

const { encryptToken } = await import("../../crypto");
const { getActiveOutputKeysForUser, listActiveIngestKeysForUser } = await import("./account-keys");

describe("listActiveIngestKeysForUser", () => {
  const keys = () => [
    { id: "key-1", user_id: "u1", is_active: true },
    { id: "key-2", user_id: "u1", is_active: true },
    { id: "off", user_id: "u1", is_active: false },
    { id: "other", user_id: "u2", is_active: true },
  ];
  const list = async (keyId?: string) =>
    (await listActiveIngestKeysForUser(createTestClient({ ingest_stream_keys: keys() }), "u1", keyId)).map((key) => key.id);

  test("the user's active keys, or only the one asked for", async () => {
    expect(await list()).toEqual(["key-1", "key-2"]);
    expect(await list("key-2")).toEqual(["key-2"]);
    expect(await list("off")).toEqual([]);
    expect(await list("other")).toEqual([]);
  });

  test("oldest first, with the hash and never the key itself", async () => {
    const { client, requests } = createAnsweringClient([{ data: [] }]);
    await listActiveIngestKeysForUser(client, "u1");
    expect(requests[0]!.params.select).toBe("id,label,stream_key_hash,stream_key_prefix");
    expect(requests[0]!.params.order).toBe("created_at.asc,id.asc");
  });
});

describe("getActiveOutputKeysForUser", () => {
  const encrypted = (outputKey: string) => {
    const { ciphertext, iv, authTag } = encryptToken(outputKey);
    return { output_key: null, output_key_ciphertext: ciphertext, output_key_iv: iv, output_key_tag: authTag };
  };
  const row = (id: string, label: string, secret: object, extra: object = {}) => ({
    id,
    user_id: "u1",
    is_active: true,
    ingest_stream_keys: { label },
    ...secret,
    ...extra,
  });

  test("every active output key of the account, decrypted, named after its ingest key", async () => {
    const plain = { output_key: "out-plain", output_key_ciphertext: null, output_key_iv: null, output_key_tag: null };
    const client = createTestClient({
      ingest_output_keys: [
        row("out-1", "Camera 1", encrypted("out-encrypted")),
        row("out-2", "Camera 2", plain),
        row("off", "Camera 1", encrypted("out-off"), { is_active: false }),
        row("other", "Camera 9", encrypted("out-other"), { user_id: "u2" }),
      ],
    });
    expect(await getActiveOutputKeysForUser(client, "u1")).toEqual([
      { id: "out-1", label: "Camera 1", output_key: "out-encrypted" },
      { id: "out-2", label: "Camera 2", output_key: "out-plain" },
    ]);
  });

  test("throws for a key that can't be decrypted instead of leaving it out", async () => {
    const broken = { ...encrypted("out"), output_key_tag: encrypted("other").output_key_tag };
    const client = createTestClient({ ingest_output_keys: [row("out-1", "Camera 1", broken)] });
    await expect(getActiveOutputKeysForUser(client, "u1")).rejects.toThrow();
  });

  test("oldest first, in an order that stays the same", async () => {
    const { client, requests } = createAnsweringClient([{ data: [] }]);
    await getActiveOutputKeysForUser(client, "u1");
    expect(requests[0]!.params.order).toBe("created_at.asc,id.asc");
  });
});
