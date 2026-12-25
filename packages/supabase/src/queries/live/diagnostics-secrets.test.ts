import { beforeEach, describe, expect, it } from "bun:test";
import { randomBytes } from "crypto";
import { encryptToken } from "../../crypto";
import { createAnsweringClient, createTestClient, type TestRow } from "../../lib/test-client";
import { getLiveDiagnosticsSecrets, LiveDiagnosticsSecretsError } from "./diagnostics-secrets";

// Dummy key, for the values below.
process.env.TOKEN_ENCRYPTION_KEY ??= randomBytes(32).toString("hex");

const ME = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const NOW = new Date("2026-12-18T12:00:00Z");
const SOON = "2026-12-18T13:00:00Z";
const PAST = "2026-12-18T11:00:00Z";

function sealed(prefix: string, value: string): TestRow {
  const { ciphertext, iv, authTag } = encryptToken(value);
  return { [`${prefix}_ciphertext`]: ciphertext, [`${prefix}_iv`]: iv, [`${prefix}_tag`]: authTag };
}
const NO_PASSPHRASE = { srt_passphrase_ciphertext: null, srt_passphrase_iv: null, srt_passphrase_tag: null };

let tables: Record<string, TestRow[]>;
const read = () => getLiveDiagnosticsSecrets(createTestClient(tables), ME, NOW);

beforeEach(() => {
  tables = {
    ingest_stream_keys: [
      { user_id: ME, is_active: true, stream_key_hash: "a".repeat(64), stream_key_prefix: "aaaaaaaa", ...sealed("srt_passphrase", "my-passphrase-1") },
      { user_id: ME, is_active: false, stream_key_hash: "b".repeat(64), stream_key_prefix: "bbbbbbbb", ...NO_PASSPHRASE },
      { user_id: OTHER, is_active: true, stream_key_hash: "c".repeat(64), stream_key_prefix: "cccccccc", ...sealed("srt_passphrase", "their-passphrase") },
    ],
    ingest_output_keys: [
      { user_id: ME, output_key: null, ...sealed("output_key", "my-output-key") },
      { user_id: OTHER, output_key: null, ...sealed("output_key", "their-output-key") },
    ],
    live_sessions: [
      { user_id: ME, expires_at: SOON, ...sealed("secret", "my-live-secret") },
      { user_id: ME, expires_at: PAST, ...sealed("secret", "my-expired-secret") },
      { user_id: OTHER, expires_at: SOON, ...sealed("secret", "their-live-secret") },
    ],
    plugin_sessions: [{ user_id: ME, expires_at: SOON, ...sealed("secret", "my-plugin-secret") }],
    obs_instances: [
      { user_id: ME, ...sealed("obs_ws_password", "my-obs-password"), ...sealed("vnc_password", "my-vnc-password") },
      { user_id: ME, obs_ws_password_ciphertext: null, vnc_password_ciphertext: null },
    ],
  };
});

describe("getLiveDiagnosticsSecrets", () => {
  it("reads the user's own, decrypted, and the hashes of every stream key", async () => {
    expect(await read()).toEqual({
      streamKeys: [
        { stream_key_hash: "a".repeat(64), stream_key_prefix: "aaaaaaaa" },
        { stream_key_hash: "b".repeat(64), stream_key_prefix: "bbbbbbbb" },
      ],
      srtPassphrases: ["my-passphrase-1"],
      secrets: ["my-output-key", "my-live-secret", "my-plugin-secret", "my-obs-password", "my-vnc-password"],
    });
  });

  it("never asks for a plain stream key", async () => {
    const { client, requests } = createAnsweringClient(Array.from({ length: 5 }, () => ({ data: [] })));
    await getLiveDiagnosticsSecrets(client, ME, NOW);
    const keys = requests.find((request) => request.path === "ingest_stream_keys")!;
    expect(keys.params.select!.split(",")).not.toContain("stream_key");
  });

  it("names the table when a secret can't be decrypted, and nothing of the secret", async () => {
    const broken = String(tables.plugin_sessions![0]!.secret_ciphertext);
    tables.plugin_sessions![0]!.secret_tag = Buffer.alloc(16).toString("base64");
    const failure = await read().catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(LiveDiagnosticsSecretsError);
    expect(failure).toHaveProperty("table", "plugin_sessions");
    expect(failure).not.toHaveProperty("cause");
    expect(Bun.inspect(failure)).not.toContain(broken);
  });

  it("throws when any of the tables can't be read", async () => {
    const order = ["ingest_stream_keys", "ingest_output_keys", "live_sessions", "plugin_sessions", "obs_instances"];
    for (const [failing, table] of order.entries()) {
      const answers = order.map((_, i) => (i === failing ? { error: { code: "57014", message: "secret-in-message" } } : { data: [] }));
      const { client } = createAnsweringClient(answers);
      await expect(getLiveDiagnosticsSecrets(client, ME, NOW)).rejects.toThrow(`Couldn't read the secrets in ${table}`);
    }
  });
});
