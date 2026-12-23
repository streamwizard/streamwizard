import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import type { ShowcaseClipRow } from "@repo/supabase/queries/clips/clips";

let rows: ShowcaseClipRow[];
let rowsFail: boolean;
let hidden: Set<string> | null;
let asked: string[][];

const realCache = { ...(await import("next/cache")) };
mock.module("next/cache", () => ({ ...realCache, unstable_cache: (load: unknown) => load }));
const realAdmin = { ...(await import("@repo/supabase/next/admin")) };
mock.module("@repo/supabase/next/admin", () => ({ ...realAdmin, createAdminClient: () => ({}), supabaseAdmin: {} }));
const realClips = { ...(await import("@repo/supabase/queries/clips/clips")) };
mock.module("@repo/supabase/queries/clips/clips", () => ({
  ...realClips,
  getShowcaseClips: async () => {
    if (rowsFail) throw new Error("db down");
    return rows;
  },
  getHiddenShowcaseChannels: async (_client: unknown, names: string[]) => {
    asked.push(names);
    if (!hidden) throw new Error("db down");
    return hidden;
  },
}));
const realGames = { ...(await import("@/lib/twitch/twitch-games")) };
mock.module("@/lib/twitch/twitch-games", () => ({ ...realGames, getGameNames: async () => ({}) }));
spyOn(await import("@repo/sentry"), "reportError").mockImplementation(() => {});

const { fallbackClipCards } = await import("@/components/public/home/demo-data");
const { getShowcaseClips } = await import("./showcase-clips");

const row = (n: number): ShowcaseClipRow => ({
  twitch_clip_id: `clip-${n}`,
  title: `Clip ${n}`,
  creator_name: "viewer",
  broadcaster_name: "streamer",
  view_count: 100 - n,
  duration: 10,
  thumbnail_url: "https://static-cdn.jtvnw.net/x.jpg",
  url: null,
  embed_url: null,
  created_at_twitch: null,
  game_id: null,
});

beforeEach(() => {
  rows = [row(1), row(2)];
  rowsFail = false;
  hidden = new Set();
  asked = [];
});
afterAll(() => {
  mock.restore();
  mock.module("next/cache", () => realCache);
  mock.module("@repo/supabase/next/admin", () => realAdmin);
  mock.module("@repo/supabase/queries/clips/clips", () => realClips);
  mock.module("@/lib/twitch/twitch-games", () => realGames);
});

const channels = async () => (await getShowcaseClips()).map((clip) => clip.broadcaster);
const someone = fallbackClipCards[0]!.broadcaster;

test("a short list is topped up with the example clips", async () => {
  const shown = await channels();
  expect(shown.slice(0, 2)).toEqual(["streamer", "streamer"]);
  expect(shown).toContain(someone);
});

test("an example clip goes too when its channel keeps clips off our pages", async () => {
  hidden = new Set([someone.toLowerCase()]);
  const shown = await channels();
  expect(shown).not.toContain(someone);
  expect(shown.length).toBeGreaterThan(2);
  expect(asked[0]).toContain(someone);

  rowsFail = true;
  expect(await channels()).not.toContain(someone);
});

test("when it can't be checked, no example clip shows", async () => {
  hidden = null;
  expect(await channels()).toEqual(["streamer", "streamer"]);
  rowsFail = true;
  expect(await channels()).toEqual([]);
});

test("a full list needs no example clips", async () => {
  rows = Array.from({ length: 12 }, (_, i) => row(i));
  expect(await channels()).toHaveLength(12);
  expect(asked).toEqual([]);
});
