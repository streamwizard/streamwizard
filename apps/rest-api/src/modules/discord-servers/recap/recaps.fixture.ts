import { spyOn } from "bun:test";
import * as recapQueries from "@repo/supabase/queries/discord/servers/recap";
import type { DiscordRecapPost } from "@repo/supabase/queries/discord/servers/recap";
import { postStates } from "../posts.fixture";

// The recaps in memory, for tests. It does what save_discord_recap_part() and
// claim_discord_recap_posts() do, which have their own tests in
// supabase/tests/database/discord_recap_parts.test.sql.

const MINUTE_MS = 60_000;
const WAIT_MS = 22 * MINUTE_MS;
const HOLD_MS = 48 * 60 * MINUTE_MS;

export interface FakeStream {
  id: string;
  startedAt: string;
  /** When it really ended. Null while it runs. */
  endedAt: string | null;
  peak: number | null;
}

/** What broadcaster_live_status says: the channel's last stream, and its end when we heard about that. */
export interface LiveRow {
  streamId: string;
  isLive: boolean;
  endedAt: string | null;
}

export function createFakeRecaps() {
  const db = {
    recaps: [] as DiscordRecapPost[],
    streams: [] as FakeStream[],
    live: null as LiveRow | null,
    /** The servers of the channel where the recap is on. */
    activeServers: (): string[] => [],
  };

  const startOf = (id: string) => Date.parse(db.streams.find((stream) => stream.id === id)?.startedAt ?? "");
  const isHeld = (post: DiscordRecapPost) => Date.parse(post.due_at) > Date.now() + WAIT_MS;
  /** Null while one of them is on. An end nobody told us about is as late as the last look at the stream. */
  function endOf(ids: string[]): number | null {
    const live = db.live && ids.includes(db.live.streamId) ? db.live : null;
    if (live?.isLive) return null;
    if (live?.endedAt) return Date.parse(live.endedAt);
    const ends = db.streams.filter((stream) => ids.includes(stream.id)).map((stream) => Date.parse(stream.endedAt ?? stream.startedAt));
    return Math.min(Math.max(...ends) + 5 * MINUTE_MS, Date.now());
  }
  const dueFrom = (post: DiscordRecapPost) => (isHeld(post) ? (endOf(post.stream_ids) ?? Infinity) + WAIT_MS : Date.parse(post.due_at));

  function savePart(guildId: string, streamId: string): void {
    if (Number.isNaN(startOf(streamId))) return;
    const own = db.recaps.find((post) => post.guild_id === guildId && post.stream_ids.includes(streamId));
    const recap =
      own ?? db.recaps.find((post) => post.guild_id === guildId && post.state === "waiting" && dueFrom(post) >= startOf(streamId));
    if (recap && recap.state !== "waiting") return;

    const ids = [...new Set([...(recap?.stream_ids ?? []), streamId])].sort((a, b) => startOf(a) - startOf(b));
    const end = endOf(ids);
    const soonest = recap && !isHeld(recap) ? Date.parse(recap.due_at) : 0;
    const due_at = new Date(end === null ? startOf(ids.at(-1)!) + HOLD_MS : Math.max(soonest, end + WAIT_MS)).toISOString();
    if (recap) {
      Object.assign(recap, { stream_ids: ids, due_at });
      return;
    }
    const now = new Date().toISOString();
    const times = { due_at, claimed_at: null, first_tried_at: null, next_attempt_at: now, created_at: now, updated_at: now };
    const post = { guild_id: guildId, stream_id: streamId, stream_ids: ids, channel_id: null, message_id: null, state: "waiting", attempts: 0 };
    db.recaps.push({ ...post, ...times });
  }

  function claim(): DiscordRecapPost[] {
    const active = db.activeServers();
    const { live } = db;
    if (live?.isLive) {
      const has = (guildId: string) =>
        db.recaps.some(
          (post) => post.guild_id === guildId && post.stream_ids.includes(live.streamId) && (post.state !== "waiting" || isHeld(post)),
        );
      for (const guildId of active) if (!has(guildId)) savePart(guildId, live.streamId);
    }
    for (const post of db.recaps) {
      if (post.state === "waiting" && isHeld(post) && endOf(post.stream_ids) !== null) savePart(post.guild_id, post.stream_id);
    }
    return db.recaps
      .filter((post) => active.includes(post.guild_id))
      .flatMap((post) => {
        const late = Date.now() - Date.parse(post.due_at);
        return postStates.claim(post, late >= 0 && late < 12 * 60 * MINUTE_MS) ?? [];
      });
  }

  /** Puts the queries of the recaps on this table. mock.restore() takes them off. */
  function install(): void {
    const of = (key: { guild_id: string; stream_id: string }) =>
      db.recaps.find((post) => post.guild_id === key.guild_id && post.stream_id === key.stream_id)!;
    spyOn(recapQueries, "saveRecapPart").mockImplementation(async (_, { guildId, streamId }) => savePart(guildId, streamId));
    spyOn(recapQueries, "claimRecapPosts").mockImplementation(async () => claim());
    spyOn(recapQueries, "markRecapPosted").mockImplementation(async (_, key, { messageId }) => postStates.posted(of(key), messageId));
    spyOn(recapQueries, "retryRecapLater").mockImplementation(async (_, key, at, channelId) => {
      Object.assign(of(key), { channel_id: channelId });
      postStates.later(of(key), at);
    });
    spyOn(recapQueries, "giveBackRecap").mockImplementation(async (_, key, at) => postStates.notThere(of(key), key, at));
    spyOn(recapQueries, "failRecap").mockImplementation(async (_, key) => postStates.failed(of(key)));
  }

  return Object.assign(db, { install });
}
