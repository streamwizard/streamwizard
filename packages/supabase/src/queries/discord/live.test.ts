import { expect, test } from "bun:test";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { listDiscordLiveOptIns } from "./live";

const userIds = Array.from({ length: 1500 }, (_, i) => `87200000-0000-4000-8000-${String(i).padStart(12, "0")}`);
const tables: Record<string, Record<string, unknown>[]> = {
  integrations_discord: userIds.map((user_id, i) => ({ user_id, discord_user_id: String(700_000 + i), discord_username: `chatter${i}` })),
  integrations_twitch: userIds.slice(1).map((user_id, i) => ({ user_id, twitch_username: `streamer${i + 1}` })),
  users: userIds.map((id, i) => ({
    id,
    name: `User ${String(i).padStart(4, "0")}`,
    avatar_url: null,
    discord_live_posts: i === 1400 ? [{ posted_at: "2026-12-01T00:00:00Z" }] : [],
  })),
  user_preferences: [{ user_id: userIds[1450]!, discord_live_notifications: false, discord_live_role: false }],
};
const asked: URL[] = [];

/** Like the real one: 1000 rows at most, and nothing for an address that is too long. */
const client = createClient<Database>("http://db.test", "key", {
  global: {
    fetch: (async (address: string) => {
      const url = new URL(address);
      if (address.length > 8000) return new Response("URI too long", { status: 414 });
      asked.push(url);
      const key = url.pathname.endsWith("/users") ? "id" : "user_id";
      const wanted = url.searchParams.get(key)?.slice("in.(".length, -1).split(",");
      const offset = Number(url.searchParams.get("offset") ?? 0);
      const rows = tables[url.pathname.split("/").at(-1)!] ?? [];
      return Response.json(rows.filter((row) => !wanted || wanted.includes(row[key] as string)).slice(offset, offset + 1000));
    }) as unknown as typeof fetch,
  },
});

test("the go-live list holds everybody with Discord linked, however many there are", async () => {
  const list = await listDiscordLiveOptIns(client);
  expect(list).toHaveLength(1500);
  expect(list[0]).toEqual({
    userId: userIds[0]!,
    name: "User 0000",
    avatarUrl: null,
    discordUserId: "700000",
    discordUsername: "chatter0",
    twitchUsername: null,
    livePosts: true,
    liveRole: true,
    lastPostedAt: null,
  });
  expect(list[1400]).toMatchObject({ twitchUsername: "streamer1400", lastPostedAt: "2026-12-01T00:00:00Z", livePosts: true });
  expect(list[1450]).toMatchObject({ livePosts: false, liveRole: false });
  // A streamer can have more posts than one answer holds: only the newest is asked for.
  const users = asked.find((url) => url.pathname.endsWith("/users"))!.searchParams;
  expect([users.get("discord_live_posts.order"), users.get("discord_live_posts.limit")]).toEqual(["posted_at.desc", "1"]);
});
