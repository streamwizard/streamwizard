import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { createCipheriv, randomBytes } from "crypto";
import type { supabase } from "@repo/supabase";

const LEGACY = randomBytes(32).toString("hex");
const K2 = randomBytes(32).toString("hex");
const saved = {
  key: process.env.TOKEN_ENCRYPTION_KEY,
  keys: process.env.TOKEN_ENCRYPTION_KEYS,
  id: process.env.TOKEN_ENCRYPTION_KEY_ID,
};

const { decryptToken, tokenKeyId } = await import("@repo/supabase/crypto");
const { reencryptSecrets } = await import("@/modules/secrets/reencrypt");

type Row = Record<string, string | null>;

/** In-memory stand-in for the PostgREST calls the encrypted-columns queries make.
 *  `afterRead` gets the column a page was read for, before anything is written. */
function fakeClient(tables: Record<string, Row[]>, afterRead: (column: string) => void = () => {}) {
  return {
    from(table: string) {
      const filters: ((row: Row) => boolean)[] = [];
      let patch: Row | null = null;
      let readColumn = "";
      let limit = Number.POSITIVE_INFINITY;
      const rows = () =>
        (tables[table] ?? [])
          .filter((row) => filters.every((f) => f(row)))
          .sort((a, b) => String(a.id).localeCompare(String(b.id)))
          .slice(0, limit);
      const chain = {
        select: () => chain,
        update: (values: Row) => {
          patch = values;
          return chain;
        },
        not: (column: string) => {
          readColumn = column;
          filters.push((row) => row[column] != null);
          return chain;
        },
        eq: (column: string, value: string) => {
          filters.push((row) => row[column] === value);
          return chain;
        },
        gt: (column: string, value: string) => {
          filters.push((row) => String(row[column]) > value);
          return chain;
        },
        order: () => chain,
        limit: (n: number) => {
          limit = n;
          return chain;
        },
        then: (resolve: (value: { data: Row[]; error: null }) => unknown) => {
          const matched = rows();
          if (patch) for (const row of matched) Object.assign(row, patch);
          const data = matched.map((r) => ({ ...r }));
          if (!patch) afterRead(readColumn);
          return resolve({ data, error: null });
        },
      };
      return chain;
    },
  } as unknown as typeof supabase;
}

/** A value as the pre-versioning code stored it. */
function legacyValue(plaintext: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(LEGACY, "hex"), iv);
  const ciphertext = cipher.update(plaintext, "utf8", "base64") + cipher.final("base64");
  return { ciphertext, iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64") };
}

function twitchRow(id: string, access: string, refresh: string): Row {
  const a = legacyValue(access);
  const r = legacyValue(refresh);
  return {
    id,
    access_token_ciphertext: a.ciphertext,
    access_token_iv: a.iv,
    access_token_tag: a.tag,
    refresh_token_ciphertext: r.ciphertext,
    refresh_token_iv: r.iv,
    refresh_token_tag: r.tag,
  };
}

/** A row whose encrypted value sits in the columns `<prefix>_ciphertext`, `_iv` and `_tag`. */
function encryptedRow(id: string, prefix: string, plaintext: string): Row {
  const { ciphertext, iv, tag } = legacyValue(plaintext);
  return { id, [`${prefix}_ciphertext`]: ciphertext, [`${prefix}_iv`]: iv, [`${prefix}_tag`]: tag };
}

let tables: Record<string, Row[]>;

beforeEach(() => {
  process.env.TOKEN_ENCRYPTION_KEY = LEGACY;
  process.env.TOKEN_ENCRYPTION_KEYS = `k2:${K2}`;
  process.env.TOKEN_ENCRYPTION_KEY_ID = "k2";
  tables = {
    integrations_twitch: [twitchRow("a", "access-a", "refresh-a"), twitchRow("b", "access-b", "refresh-b")],
    ingest_output_keys: [
      { id: "o1", output_key: "out-plain", output_key_ciphertext: null, output_key_iv: null, output_key_tag: null },
    ],
  };
});

afterAll(() => {
  for (const [name, value] of [
    ["TOKEN_ENCRYPTION_KEY", saved.key],
    ["TOKEN_ENCRYPTION_KEYS", saved.keys],
    ["TOKEN_ENCRYPTION_KEY_ID", saved.id],
  ] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

describe("reencryptSecrets", () => {
  test("moves legacy rows to the current key and keeps their values", async () => {
    const report = await reencryptSecrets(fakeClient(tables), { dryRun: false });

    expect(report.keyIdsBefore["integrations_twitch.access_token"]).toEqual({ legacy: 2 });
    expect(report.reencrypted).toBe(4);
    expect(report.failed).toEqual([]);
    for (const row of tables.integrations_twitch!) {
      expect(tokenKeyId(row.access_token_ciphertext!)).toBe("k2");
      expect(tokenKeyId(row.refresh_token_ciphertext!)).toBe("k2");
    }
    const a = tables.integrations_twitch![0]!;
    expect(decryptToken(a.access_token_ciphertext!, a.access_token_iv!, a.access_token_tag!)).toBe("access-a");
    expect(decryptToken(a.refresh_token_ciphertext!, a.refresh_token_iv!, a.refresh_token_tag!)).toBe("refresh-a");
  });

  test.each([
    ["ingest_stream_keys", "srt_passphrase"],
    ["live_sessions", "secret"],
    ["plugin_sessions", "secret"],
  ])("moves %s.%s to the current key", async (table, prefix) => {
    const row = encryptedRow("row-1", prefix, "made-up-secret");
    const report = await reencryptSecrets(fakeClient({ [table]: [row] }), { dryRun: false });

    expect(report.keyIdsBefore[`${table}.${prefix}`]).toEqual({ legacy: 1 });
    expect(report.reencrypted).toBe(1);
    const stored = row[`${prefix}_ciphertext`]!;
    expect(tokenKeyId(stored)).toBe("k2");
    expect(decryptToken(stored, row[`${prefix}_iv`]!, row[`${prefix}_tag`]!)).toBe("made-up-secret");
  });

  test("encrypts plaintext output keys and clears the plaintext", async () => {
    const report = await reencryptSecrets(fakeClient(tables), { dryRun: false });
    const row = tables.ingest_output_keys![0]!;
    expect(report.plaintextOutputKeysEncrypted).toBe(1);
    expect(row.output_key).toBeNull();
    expect(decryptToken(row.output_key_ciphertext!, row.output_key_iv!, row.output_key_tag!)).toBe("out-plain");
  });

  test("a second run has nothing left to do", async () => {
    await reencryptSecrets(fakeClient(tables), { dryRun: false });
    const again = await reencryptSecrets(fakeClient(tables), { dryRun: false });
    expect(again.reencrypted).toBe(0);
    expect(again.plaintextOutputKeysEncrypted).toBe(0);
    expect(again.keyIdsBefore["integrations_twitch.access_token"]).toEqual({ k2: 2 });
  });

  test("a dry run writes nothing", async () => {
    const before = JSON.stringify(tables);
    const report = await reencryptSecrets(fakeClient(tables), { dryRun: true });
    expect(report.reencrypted).toBe(4);
    expect(report.plaintextOutputKeysEncrypted).toBe(1);
    expect(JSON.stringify(tables)).toBe(before);
  });

  test("keeps a value that changed after it was read, and counts it as skipped", async () => {
    const twitch = tables.integrations_twitch![0]!;
    const outputKey = tables.ingest_output_keys![0]!;
    const { refresh_token_ciphertext, refresh_token_iv, refresh_token_tag } = twitchRow("a", "", "refresh-new");
    const client = fakeClient(tables, (column) => {
      if (column === "refresh_token_ciphertext") {
        Object.assign(twitch, { refresh_token_ciphertext, refresh_token_iv, refresh_token_tag });
      }
      if (column === "output_key") outputKey.output_key = "out-new";
    });

    const report = await reencryptSecrets(client, { dryRun: false });

    expect(report.skipped).toBe(2);
    expect(twitch).toMatchObject({ refresh_token_ciphertext, refresh_token_iv, refresh_token_tag });
    expect(outputKey).toMatchObject({ output_key: "out-new", output_key_ciphertext: null });
  });

  test("reports rows it can't decrypt by id and leaves them alone", async () => {
    const broken = twitchRow("c", "x", "y");
    broken.access_token_tag = Buffer.alloc(16).toString("base64");
    tables.integrations_twitch!.push(broken);

    const report = await reencryptSecrets(fakeClient(tables), { dryRun: false });
    expect(report.failed).toEqual([{ column: "integrations_twitch.access_token", id: "c", keyId: "legacy" }]);
    expect(tokenKeyId(broken.access_token_ciphertext!)).toBe("legacy");
    expect(JSON.stringify(report)).not.toContain("access-a");
  });
});
