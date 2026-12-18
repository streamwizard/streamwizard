import { beforeEach, expect, mock, test } from "bun:test";

// Deleting a stream key cascades to its sessions, so a key that is streaming
// right now must not be deleted (SW-538).

const KEY = "4a1f0c2e-8b7d-4c3a-9e5f-1d2c3b4a5e6f";
let open = false;
let deleted: string[] = [];
const STREAM_KEY = "a3f9c2e17b4d5a6c8e9f0a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d";
/** Keys the signed-in user owns. */
let owned: Set<string>;
let saved: { id: string; userId: string; value: string | null }[] = [];

// Spread the real exports: bun shares module mocks across test files.
const realAuth = await import("@/lib/auth");
mock.module("@/lib/auth", () => ({
  ...realAuth,
  tryAuthContext: async () => ({ user: { id: "user-1" }, supabase: {} }),
}));
const realAdmin = await import("@repo/supabase/next/admin");
mock.module("@repo/supabase/next/admin", () => ({ ...realAdmin, createAdminClient: () => ({}) }));
const realIngest = await import("@repo/supabase/queries/ingest/ingest");
mock.module("@repo/supabase/queries/ingest/ingest", () => ({
  ...realIngest,
  ingestKeyHasOpenSession: async () => ({ open, error: null }),
  selectIngestKeyForUser: async (_client: unknown, id: string, userId: string) => ({
    data: owned.has(id) && userId === "user-1" ? { label: "Cam", stream_key: STREAM_KEY, is_active: true } : null,
    error: null,
  }),
  setIngestKeySrtPassphrase: async (_client: unknown, id: string, userId: string, value: string | null) => {
    saved.push({ id, userId, value });
    return { data: { id, srt_passphrase: value }, error: null };
  },
  deleteIngestKey: async (_client: unknown, id: string) => {
    deleted.push(id);
    return { error: null };
  },
}));
const realTrack = await import("@/lib/tracking/track");
mock.module("@/lib/tracking/track", () => ({ ...realTrack, track: async () => {} }));
mock.module("next/cache", () => ({ revalidatePath: () => {} }));

const { deleteIngestKey, setSrtPassphrase } = await import("./ingest-keys");

beforeEach(() => {
  open = false;
  deleted = [];
  owned = new Set([KEY]);
  saved = [];
});

test("deletes a key that no stream is using", async () => {
  expect(await deleteIngestKey(KEY)).toEqual({ error: null });
  expect(deleted).toEqual([KEY]);
});

test("refuses a key that is streaming right now", async () => {
  open = true;
  const { error } = await deleteIngestKey(KEY);
  expect(error).toContain("streaming right now");
  expect(deleted).toEqual([]);
});

// SWIRL-502: the SRT passphrase per key.
test("generate makes a 32-character [A-Za-z0-9] passphrase and saves it on the user's own key", async () => {
  const { data, error } = await setSrtPassphrase(KEY, "generate");
  expect(error).toBeNull();
  expect(saved).toHaveLength(1);
  expect(saved[0]!.value).toMatch(/^[A-Za-z0-9]{32}$/);
  expect(saved[0]).toMatchObject({ id: KEY, userId: "user-1" });
  expect(data?.srt_passphrase).toBe(saved[0]!.value);
});

test("an own passphrase is saved only when it passes the rules", async () => {
  expect((await setSrtPassphrase(KEY, "Strong-pass-1")).error).toBeNull();
  expect((await setSrtPassphrase(KEY, "short1A!")).error).toContain("10 to 79");
  expect((await setSrtPassphrase(KEY, "has space A1!")).error).toContain("No spaces");
  expect((await setSrtPassphrase(KEY, "weakweakweak")).error).toContain("Too weak");
  expect((await setSrtPassphrase(KEY, STREAM_KEY)).error).toContain("stream key");
  expect(saved.map((s) => s.value)).toEqual(["Strong-pass-1"]);
});

test("null turns it off", async () => {
  expect((await setSrtPassphrase(KEY, null)).error).toBeNull();
  expect(saved).toEqual([{ id: KEY, userId: "user-1", value: null }]);
});

test("another user's key or a malformed id saves nothing", async () => {
  owned = new Set();
  expect((await setSrtPassphrase(KEY, "generate")).error).toBe("Key not found");
  expect((await setSrtPassphrase("not-a-uuid", "generate")).error).toBe("Key not found");
  expect(saved).toEqual([]);
});
