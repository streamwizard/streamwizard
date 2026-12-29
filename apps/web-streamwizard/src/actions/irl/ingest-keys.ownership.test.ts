import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import * as sentry from "@repo/sentry";
import * as admin from "@repo/supabase/next/admin";
import * as discordQueries from "@repo/supabase/queries/discord/discord";
import * as auth from "@/lib/auth";
import * as ingestAccess from "@/lib/obs/ingest-access";
import * as tracking from "@/lib/tracking/track";

// The key tables are read and written with the service role, which sees
// everyone's rows. So the real queries run here against a small database in
// memory with the keys of two users, and only the caller's may be reached.

// Read when a key is encrypted, never sent anywhere.
process.env.TOKEN_ENCRYPTION_KEY ??= randomBytes(32).toString("hex");

type Row = Record<string, unknown>;
/** Whose rows one request was about: its user_id filter, or the user_id it stored. */
type Asked = { table: string; userIds: unknown[] };

const ME = "0e0e0000-0000-4000-8000-000000000031";
const OTHER = "0e0e0000-0000-4000-8000-000000000032";
const MY_KEY = "4e440000-0000-4000-8000-000000000031";
const OTHER_KEY = "4e440000-0000-4000-8000-000000000032";
const MY_OUTPUT = "4e550000-0000-4000-8000-000000000031";
const OTHER_OUTPUT = "4e550000-0000-4000-8000-000000000032";

let tables: Record<string, Row[]>;
let requests: Asked[];
let databaseDown: boolean;

/** Answers the Supabase client like PostgREST: `column=eq.value` filters, one object or a list. */
async function database(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  if (databaseDown) return Response.json({ message: "connection refused" }, { status: 500 });
  const url = new URL(String(input));
  const table = url.pathname.replace("/rest/v1/", "");
  const method = init?.method ?? "GET";
  const body = init?.body ? (JSON.parse(String(init.body)) as Row) : {};
  const filters = [...url.searchParams].filter(([, value]) => value.startsWith("eq."));
  const asked = url.searchParams.getAll("user_id").map((value) => value.replace(/^eq\./, ""));
  requests.push({ table, userIds: method === "POST" ? [body.user_id] : asked });

  let rows = (tables[table] ?? []).filter((row) => filters.every(([column, value]) => `eq.${row[column]}` === value));
  if (method === "PATCH") for (const row of rows) Object.assign(row, body);
  if (method === "DELETE") tables[table] = tables[table]!.filter((row) => !rows.includes(row));
  if (method === "POST") {
    rows = [{ id: crypto.randomUUID(), ...body }];
    tables[table]!.push(rows[0]!);
  }
  // An output key comes with the name of its ingest key.
  if (table === "ingest_output_keys")
    rows = rows.map((row) => ({ ...row, ingest_stream_keys: { label: rowOf("ingest_stream_keys", String(row.key_id))?.label } }));
  if (!new Headers(init?.headers).get("accept")?.includes("pgrst.object")) return Response.json(rows);
  return rows[0] ? Response.json(rows[0]) : Response.json({ code: "PGRST116", message: "no rows" }, { status: 406 });
}

const realCache = { ...(await import("next/cache")) };
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {} }));
const signedIn = spyOn(auth, "tryAuthContext");
const hasPlan = spyOn(ingestAccess, "canCreateIngestKeys");
const report = spyOn(sentry, "reportError").mockReturnValue(undefined);
spyOn(tracking, "track").mockResolvedValue(undefined);
spyOn(discordQueries, "getDiscordUserIdForUser").mockResolvedValue(null);
spyOn(admin, "createAdminClient").mockReturnValue(
  createClient("https://database.test", "service-role", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: database as typeof fetch },
  }),
);
afterAll(() => {
  mock.restore();
  mock.module("next/cache", () => realCache);
});

const ingest = await import("./ingest-keys");
const output = await import("./ingest-output-keys");

const outputKey = (id: string, userId: string, keyId: string, secret: string): Row => ({
  id,
  user_id: userId,
  key_id: keyId,
  output_key: secret,
});
const rowOf = (table: string, id: string) => tables[table]!.find((row) => row.id === id);

beforeEach(() => {
  tables = {
    ingest_stream_keys: [
      { id: MY_KEY, user_id: ME, label: "Camera", stream_key_hash: "my hash", stream_key_prefix: "a3f9c2e1" },
      { id: OTHER_KEY, user_id: OTHER, label: "Their camera", stream_key_hash: "their hash", stream_key_prefix: "b4e8d3f2" },
    ],
    ingest_output_keys: [
      outputKey(MY_OUTPUT, ME, MY_KEY, "my secret"),
      outputKey(OTHER_OUTPUT, OTHER, OTHER_KEY, "their secret"),
    ],
  };
  requests = [];
  databaseDown = false;
  signedIn.mockResolvedValue({ user: { id: ME }, supabase: {}, broadcasterId: "1001" } as never);
  hasPlan.mockResolvedValue(true);
  report.mockClear();
});

/** Everything asked of the database names the caller, and nobody else. */
function expectOnlyMe(count: number) {
  expect(requests.map(({ userIds }) => userIds)).toEqual(Array(count).fill([ME]));
}

describe("ingest keys", () => {
  test("the list holds the caller's own keys", async () => {
    const { data } = await ingest.listIngestKeys();
    expect(data?.map((key) => key.id)).toEqual([MY_KEY]);
    expectOnlyMe(1);
  });

  test("replacing changes the caller's own key, and nobody else's", async () => {
    expect((await ingest.rotateIngestKey(OTHER_KEY)).data).toBeNull();
    expect(rowOf("ingest_stream_keys", OTHER_KEY)?.stream_key_hash).toBe("their hash");

    const { data } = await ingest.rotateIngestKey(MY_KEY);
    expect(data?.stream_key).toHaveLength(64);
    expect(rowOf("ingest_stream_keys", MY_KEY)?.stream_key_hash).not.toBe("my hash");
    expectOnlyMe(2);
  });

  test("removing takes the caller's own key, and nobody else's", async () => {
    await ingest.deleteIngestKey(OTHER_KEY);
    expect(rowOf("ingest_stream_keys", OTHER_KEY)).toBeDefined();

    expect(await ingest.deleteIngestKey(MY_KEY)).toEqual({ error: null });
    expect(rowOf("ingest_stream_keys", MY_KEY)).toBeUndefined();
    // Each time: two questions about a running stream, then the delete.
    expectOnlyMe(6);
  });

  test("a key with a stream on it stays", async () => {
    tables.ingest_sessions = [{ id: "s", user_id: ME, key_id: MY_KEY, started_at: new Date().toISOString(), ended_at: null }];
    expect((await ingest.deleteIngestKey(MY_KEY)).error).toContain("streaming right now");
    expect(rowOf("ingest_stream_keys", MY_KEY)).toBeDefined();
    expectOnlyMe(1);
  });

  test("a passphrase goes on the caller's own key, stored encrypted, and on nobody else's", async () => {
    const passphrase = "correct-horse-battery";
    expect((await ingest.setSrtPassphrase(OTHER_KEY, passphrase)).error).toBe("Key not found");
    expect(rowOf("ingest_stream_keys", OTHER_KEY)).not.toHaveProperty("srt_passphrase_ciphertext");

    expect(await ingest.setSrtPassphrase(MY_KEY, passphrase)).toEqual({ error: null });
    expect(rowOf("ingest_stream_keys", MY_KEY)?.srt_passphrase_ciphertext).toBeString();
    expect(JSON.stringify(tables)).not.toContain(passphrase);

    expect(await ingest.setSrtPassphrase(MY_KEY, null)).toEqual({ error: null });
    expect(rowOf("ingest_stream_keys", MY_KEY)?.srt_passphrase_ciphertext).toBeNull();
    expectOnlyMe(5);
  });

  test("a new key and its output key belong to the caller", async () => {
    tables.ingest_stream_keys = tables.ingest_stream_keys!.filter((row) => row.id !== MY_KEY);
    const { data } = await ingest.createIngestKey("Camera");
    expect(rowOf("ingest_stream_keys", data!.id)).toMatchObject({ user_id: ME, label: "Camera" });
    expect(tables.ingest_output_keys!.at(-1)).toMatchObject({ user_id: ME, key_id: data!.id });
    expectOnlyMe(3);
  });
});

describe("output keys", () => {
  test("the list holds the caller's own keys, also when asked for another user's", async () => {
    expect((await output.listOutputKeys()).data?.map((key) => [key.label, key.output_key])).toEqual([["Camera", "my secret"]]);
    expect((await output.listOutputKeys(OTHER_KEY)).data).toEqual([]);
    expectOnlyMe(2);
  });

  test("a new one only goes with an ingest key of the caller", async () => {
    expect(await output.createOutputKey(OTHER_KEY)).toEqual({ data: null, error: "Stream key not found" });
    expect(tables.ingest_output_keys).toHaveLength(2);

    const { data } = await output.createOutputKey(MY_KEY);
    expect(rowOf("ingest_output_keys", data!.id)).toMatchObject({ user_id: ME, key_id: MY_KEY });
    expect(rowOf("ingest_output_keys", data!.id)).not.toHaveProperty("label");
    expect(data).toMatchObject({ label: "Camera" });
    expect(data).not.toHaveProperty("ingest_stream_keys");
    // Shown to its owner, stored encrypted.
    expect(rowOf("ingest_output_keys", data!.id)?.output_key).toBeNull();
    expect(data!.output_key).toHaveLength(64);
    expectOnlyMe(3);
  });

  test("replacing changes the caller's own key, and nobody else's", async () => {
    expect((await output.rotateOutputKey(OTHER_OUTPUT)).data).toBeNull();
    expect(rowOf("ingest_output_keys", OTHER_OUTPUT)?.output_key).toBe("their secret");

    const { data } = await output.rotateOutputKey(MY_OUTPUT);
    expect(data?.output_key).toHaveLength(64);
    expect(rowOf("ingest_output_keys", MY_OUTPUT)?.output_key).toBeNull();
    expectOnlyMe(2);
  });

  test("removing takes the caller's own key, and nobody else's", async () => {
    await output.deleteOutputKey(OTHER_OUTPUT);
    expect(rowOf("ingest_output_keys", OTHER_OUTPUT)).toBeDefined();

    expect(await output.deleteOutputKey(MY_OUTPUT)).toEqual({ error: null });
    expect(rowOf("ingest_output_keys", MY_OUTPUT)).toBeUndefined();
    expectOnlyMe(2);
  });

  test("making or replacing one needs a plan, seeing and removing doesn't", async () => {
    hasPlan.mockResolvedValue(false);
    const refused = { data: null, error: ingestAccess.INGEST_PLAN_REQUIRED };
    expect(await output.createOutputKey(MY_KEY)).toEqual(refused);
    expect(await output.rotateOutputKey(MY_OUTPUT)).toEqual(refused);
    expect(requests).toEqual([]);

    expect((await output.listOutputKeys()).data).toHaveLength(1);
    expect(await output.deleteOutputKey(MY_OUTPUT)).toEqual({ error: null });
  });

  test("a value that isn't an id never reaches the database", async () => {
    const id = `${MY_KEY}&user_id=eq.${OTHER}`;
    expect((await output.createOutputKey(id)).error).toBe("Stream key not found");
    expect((await output.listOutputKeys(id)).error).toBe("Stream key not found");
    expect((await output.rotateOutputKey(id)).error).toBe("Key not found");
    expect((await output.deleteOutputKey(id)).error).toBe("Key not found");
    expect(requests).toEqual([]);
  });

  test("a failed query answers in our own words and is reported", async () => {
    databaseDown = true;
    expect((await output.listOutputKeys()).error).toBe("Couldn't load your output keys. Try again?");
    expect((await output.rotateOutputKey(MY_OUTPUT)).error).toBe("Couldn't rotate the output key. Try again?");
    expect((await output.deleteOutputKey(MY_OUTPUT)).error).toBe("Couldn't delete the output key. Try again?");
    expect(report).toHaveBeenCalledTimes(3);
  });
});
