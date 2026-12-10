import { beforeEach, expect, mock, test } from "bun:test";

// Deleting a stream key cascades to its sessions, so a key that is streaming
// right now must not be deleted (SW-538).

const KEY = "4a1f0c2e-8b7d-4c3a-9e5f-1d2c3b4a5e6f";
let open = false;
let deleted: string[] = [];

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
  deleteIngestKey: async (_client: unknown, id: string) => {
    deleted.push(id);
    return { error: null };
  },
}));
const realTrack = await import("@/lib/tracking/track");
mock.module("@/lib/tracking/track", () => ({ ...realTrack, track: async () => {} }));
mock.module("next/cache", () => ({ revalidatePath: () => {} }));

const { deleteIngestKey } = await import("./ingest-keys");

beforeEach(() => {
  open = false;
  deleted = [];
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
