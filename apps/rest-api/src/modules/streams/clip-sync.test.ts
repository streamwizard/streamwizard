import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { TwitchApi } from "@repo/twitch-api";

// syncTwitch only fans out over Helix when claimClipSync grants the sync
// (SW-480): a skipped sync makes no Twitch call and writes no status.

type Claim = { claimed: true } | { claimed: false; lastSync: string | null; status: "syncing" | "completed" | "failed" | null };

let claim: Claim;
let claimCalls: { userId: string; cooldownMs: number }[];
let statusUpdates: { status: string; count?: number; error?: string | null }[];
let helixCalls: number;
let helixFails: boolean;
let upserted: { twitch_clip_id: string; gone_from_twitch?: boolean; twitch_checked_at?: string }[] = [];

mock.module("@repo/sentry", () => ({ reportError: () => {} }));
mock.module("@repo/supabase", () => ({ supabase: {} }));
// Spread the real exports: bun shares module mocks across test files.
const realUser = await import("@repo/supabase/queries/users/user");
mock.module("@repo/supabase/queries/users/user", () => ({
  ...realUser,
  getTwitchUserIdByUserId: async (_c: unknown, userId: string) => (userId === "user-1" ? "1001" : null),
}));
const realSync = await import("@repo/supabase/queries/clips/sync");
mock.module("@repo/supabase/queries/clips/sync", () => ({
  ...realSync,
  claimClipSync: async (_c: unknown, userId: string, _now: Date, cooldownMs: number) => {
    claimCalls.push({ userId, cooldownMs });
    return claim;
  },
  updateClipSyncStatus: async (_c: unknown, _userId: string, status: string, count?: number, error?: string | null) => {
    statusUpdates.push({ status, count, error });
  },
}));
const realClips = await import("@repo/supabase/queries/clips/clips");
mock.module("@repo/supabase/queries/clips/clips", () => ({ ...realClips, upsertClips: async (_c: unknown, rows: typeof upserted) => void upserted.push(...rows) }));
const goneClips = await import("./gone-clips");
const checkMissing = spyOn(goneClips, "checkMissingClips").mockImplementation(async () => {});
afterAll(() => void mock.restore());
const realVods = await import("@repo/supabase/queries/stream/vods");
mock.module("@repo/supabase/queries/stream/vods", () => ({ ...realVods, getVodsByVideoIds: async () => new Set<string>() }));

const { syncTwitch, syncTwitchClips } = await import("./clip-sync");

const twitch = {
  clips: {
    getClips: async () => {
      helixCalls++;
      if (helixFails) throw new Error("helix down");
      return { data: [{ id: "c1", video_id: "" }, { id: "c2", video_id: "" }], pagination: {} };
    },
  },
} as unknown as TwitchApi;

beforeEach(() => {
  claim = { claimed: true };
  claimCalls = [];
  statusUpdates = [];
  helixCalls = 0;
  helixFails = false;
  upserted = [];
  checkMissing.mockClear();
});

describe("syncTwitch", () => {
  test("asks for the claim with a one-hour cooldown", async () => {
    await syncTwitch("user-1", twitch);
    expect(claimCalls).toEqual([{ userId: "user-1", cooldownMs: 60 * 60 * 1000 }]);
  });

  test("a granted claim syncs and marks the sync completed", async () => {
    expect(await syncTwitch("user-1", twitch)).toEqual({ clipsCount: 2 });
    expect(helixCalls).toBe(1);
    expect(statusUpdates).toEqual([{ status: "completed", count: 2, error: undefined }]);
  });

  test("a sync inside the cooldown is skipped without touching Twitch", async () => {
    claim = { claimed: false, lastSync: "2026-11-04T11:50:00.000Z", status: "completed" };
    expect(await syncTwitch("user-1", twitch)).toEqual({ skipped: true, running: false, lastSync: "2026-11-04T11:50:00.000Z" });
    expect(helixCalls).toBe(0);
    expect(statusUpdates).toEqual([]);
  });

  test("a sync that is already running is skipped and reported as running", async () => {
    claim = { claimed: false, lastSync: "2026-11-04T11:59:00.000Z", status: "syncing" };
    expect(await syncTwitch("user-1", twitch)).toMatchObject({ skipped: true, running: true });
    expect(helixCalls).toBe(0);
  });

  test("a failed sync is marked failed and rethrown", async () => {
    helixFails = true;
    await expect(syncTwitch("user-1", twitch)).rejects.toThrow("helix down");
    expect(checkMissing).not.toHaveBeenCalled();
    expect(statusUpdates).toEqual([{ status: "failed", count: undefined, error: "helix down" }]);
  });

  test("a user without a Twitch account makes no Twitch call, and the sync is marked failed", async () => {
    await expect(syncTwitch("user-2", twitch)).rejects.toThrow("Twitch integration not found");
    expect(helixCalls).toBe(0);
    expect(statusUpdates).toEqual([{ status: "failed", count: undefined, error: "Twitch integration not found for user" }]);
  });
});

describe("syncTwitchClips", () => {
  test("a clip that Twitch gives shows again, and the rest is looked up once the list is in", async () => {
    await syncTwitchClips("user-1", twitch, new AbortController().signal);
    expect(upserted.map((row) => [row.twitch_clip_id, row.gone_from_twitch])).toEqual([["c1", false], ["c2", false]]);

    const [userId, , { startedAt, knownClipId }] = checkMissing.mock.lastCall!;
    expect([userId, knownClipId]).toEqual(["user-1", "c1"]);
    for (const row of upserted) expect(Date.parse(row.twitch_checked_at!)).toBeGreaterThanOrEqual(startedAt.getTime());
  });

  test("ends between two pages when the process is stopping", async () => {
    const stopping = new AbortController();
    let pages = 0;
    const endless = {
      clips: {
        getClips: async () => {
          pages++;
          if (pages === 2) stopping.abort();
          return { data: [{ id: `c${pages}`, video_id: "" }], pagination: { cursor: `next-${pages}` } };
        },
      },
    } as unknown as TwitchApi;

    await expect(syncTwitchClips("user-1", endless, stopping.signal)).rejects.toThrow("restarted");
    expect(pages).toBe(2);
  });
});
