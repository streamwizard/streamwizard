import { spyOn } from "bun:test";
import * as alertQueries from "@repo/supabase/queries/discord/servers/alerts";
import type { DiscordAlertPost, DiscordAlertTarget } from "@repo/supabase/queries/discord/servers/alerts";
import * as problemQueries from "@repo/supabase/queries/discord/servers/problems";
import * as serverQueries from "@repo/supabase/queries/discord/servers/servers";
import * as settingsQueries from "@repo/supabase/queries/discord/servers/settings";
import { ADDED_BY } from "./discord.fixture";

// The tables of the alerts in memory, for tests. It does what the queries and
// claim_discord_alert_posts() do, so more than one process can work on it.

const MINUTE_MS = 60_000;
const now = () => new Date().toISOString();
const isOpen = (post: DiscordAlertPost) => ["sending", "live"].includes(post.state) && post.ended_at === null;

export function createFakeDatabase() {
  const db = {
    targets: [] as DiscordAlertTarget[],
    posts: [] as DiscordAlertPost[],
    /** As "<server> <code> <target>". */
    problems: new Set<string>(),
    /** Servers where nothing starts any more, but what runs still ends. */
    ended: new Set<string>(),
  };

  const targetOf = (id: string) => db.targets.find((target) => target.id === id) ?? null;
  const active = () => db.targets.filter((target) => target.enabled && !db.ended.has(target.guild_id));

  /** Changes the posts that match, like an UPDATE with its trigger. Returns copies. */
  function update(matches: (post: DiscordAlertPost) => boolean, values: (post: DiscordAlertPost) => Partial<DiscordAlertPost>) {
    const changed = db.posts.filter(matches);
    for (const post of changed) Object.assign(post, values(post), { updated_at: now() });
    return changed.map((post) => ({ ...post }));
  }
  const isPost = ({ id, stream_id }: Pick<DiscordAlertPost, "id" | "stream_id">) => (post: DiscordAlertPost) =>
    post.id === id && post.stream_id === stream_id;
  const hasTaken = (targetId: string | null, streamId: string) =>
    db.posts.some((post) => post.target_id === targetId && post.stream_id === streamId);

  function claim(limit: number): DiscordAlertPost[] {
    const isDue = (post: DiscordAlertPost) =>
      Date.parse(post.next_attempt_at) <= Date.now() &&
      (!post.claimed_at || Date.now() - Date.parse(post.claimed_at) >= MINUTE_MS) &&
      (post.state === "sending" || (post.state === "live" && post.ended_at !== null));
    const due = new Set(db.posts.filter(isDue).slice(0, limit));
    return update(
      (post) => due.has(post),
      ({ attempts, first_tried_at }) => ({
        claimed_at: now(),
        attempts: attempts + 1,
        first_tried_at: attempts === 0 ? now() : first_tried_at,
      }),
    );
  }

  /** Puts the queries of the alerts on these tables. mock.restore() takes them off. */
  function install(): void {
    spyOn(alertQueries, "getAlertTarget").mockImplementation(async (_, _guildId, id) => targetOf(id));
    spyOn(alertQueries, "updateAlertTarget").mockImplementation(async (_, _guildId, id, patch) => {
      const target = targetOf(id);
      if (!target) return null;
      const isElsewhere = patch.channel_id !== undefined && patch.channel_id !== target.channel_id;
      const isOnAgain = patch.enabled === true && !target.enabled;
      Object.assign(target, patch, isOnAgain ? { post_from: now() } : {});
      if (isElsewhere) {
        update(
          (post) => post.target_id === id && post.state === "sending" && post.attempts === 0,
          () => ({ next_attempt_at: now() }),
        );
      }
      return target;
    });
    spyOn(alertQueries, "listActiveTargetsOf").mockImplementation(async (_, broadcasterId) =>
      active().filter((target) => target.broadcaster_id === broadcasterId),
    );
    spyOn(alertQueries, "listFollowedChannels").mockImplementation(async () => {
      const channels = new Map<string, DiscordAlertTarget[]>();
      for (const target of active()) channels.set(target.broadcaster_id, [...(channels.get(target.broadcaster_id) ?? []), target]);
      return channels;
    });
    spyOn(alertQueries, "listOpenAlertPosts").mockImplementation(async (_, broadcasterIds) =>
      db.posts.filter((post) => isOpen(post) && (broadcasterIds?.includes(post.broadcaster_id) ?? true)).map((post) => ({ ...post })),
    );
    spyOn(alertQueries, "getLatestAlertPost").mockImplementation(async (_, targetId) => {
      const posts = db.posts.filter((post) => post.target_id === targetId);
      const latest = posts.sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at))[0];
      return latest ? { ...latest } : null;
    });
    spyOn(alertQueries, "openAlertPost").mockImplementation(async (_, target, stream) => {
      if (hasTaken(target.id, stream.id)) return null;
      const { id: target_id, guild_id, broadcaster_id, channel_id, on_end } = target;
      const at = now();
      const times = { claimed_at: at, created_at: at, first_tried_at: at, next_attempt_at: at, updated_at: at, ended_at: null };
      const details = { stream_id: stream.id, started_at: stream.startedAt, title: stream.title, category: stream.category };
      const keys = { id: `post-${db.posts.length + 1}`, target_id, guild_id, broadcaster_id, channel_id, on_end };
      const post = { ...keys, ...details, ...times, state: "sending", message_id: null, attempts: 1 };
      db.posts.push(post);
      return { ...post };
    });
    spyOn(alertQueries, "moveAlertPost").mockImplementation(async (_, from, stream) => {
      const post = db.posts.find((other) => isPost(from)(other) && other.state === from.state);
      if (!post || post.state === "failed" || (post.stream_id !== stream.id && hasTaken(post.target_id, stream.id))) return null;
      const next =
        post.state === "sending"
          ? { title: stream.title, category: stream.category }
          : { title: null, category: null, state: "live", claimed_at: null };
      return update((other) => other === post, () => ({ ...next, stream_id: stream.id, started_at: stream.startedAt, ended_at: null }))[0]!;
    });
    spyOn(alertQueries, "claimAlertPosts").mockImplementation(async (_, limit = 50) => claim(limit));
    spyOn(alertQueries, "markAlertPostLive").mockImplementation(
      async (_, id, messageId) =>
        update(
          (post) => post.id === id && ["sending", "failed"].includes(post.state),
          () => ({ state: "live", message_id: messageId, claimed_at: null }),
        ).length > 0,
    );
    spyOn(alertQueries, "saveAlertPostDetails").mockImplementation(async (_, saved, { title, category }) => {
      update((post) => isPost(saved)(post) && post.state === "live", () => ({ title, category }));
    });
    spyOn(alertQueries, "retryAlertPostLater").mockImplementation(async (_, id, at) => {
      update((post) => post.id === id, () => ({ next_attempt_at: at.toISOString(), claimed_at: null }));
    });
    spyOn(alertQueries, "giveBackAlertPost").mockImplementation(async (_, { id, attempts, channel_id }, at) => {
      update(
        (post) => post.id === id && post.state === "sending" && post.attempts === attempts,
        () => ({ channel_id, attempts: 0, next_attempt_at: at.toISOString(), claimed_at: null }),
      );
    });
    spyOn(alertQueries, "sendAlertPostAnew").mockImplementation(async (_, from, { title, category }) => {
      update(
        (post) => isPost(from)(post) && isOpen(post) && post.state === "live" && post.message_id === from.message_id,
        () => ({ title, category, state: "sending", message_id: null, attempts: 0, next_attempt_at: now() }),
      );
    });
    spyOn(alertQueries, "failAlertPost").mockImplementation(async (_, id) => {
      update((post) => post.id === id && post.state === "sending", () => ({ state: "failed", claimed_at: null }));
    });
    spyOn(alertQueries, "endAlertPosts").mockImplementation(
      async (_, { broadcasterId, streamId, endedAt }) =>
        update(
          (post) => isOpen(post) && post.broadcaster_id === broadcasterId && (streamId === null || post.stream_id === streamId),
          () => ({ ended_at: endedAt.toISOString(), next_attempt_at: now() }),
        ).length,
    );
    spyOn(alertQueries, "markAlertPostEnded").mockImplementation(
      async (_, ended) =>
        update(
          (post) => isPost(ended)(post) && post.state === "live" && post.ended_at !== null,
          () => ({ state: "ended", title: null, category: null, claimed_at: null }),
        ).length > 0,
    );

    spyOn(serverQueries, "getServer").mockImplementation(
      async (_, guildId) => ({ guild_id: guildId, added_by_discord_user_id: ADDED_BY }) as serverQueries.DiscordServer,
    );
    spyOn(serverQueries, "isServerActive").mockImplementation(async (_, guildId) => !db.ended.has(guildId));
    spyOn(settingsQueries, "getServerSettings").mockImplementation(
      async (_, guildId) => ({ alerts_enabled: !db.ended.has(guildId) }) as settingsQueries.DiscordServerSettings,
    );

    const problemKey = (guildId: string, code: string, subjectId = "") => `${guildId} ${code} ${subjectId}`;
    spyOn(problemQueries, "listProblems").mockImplementation(async (_, guildId) =>
      [...db.problems]
        .map((key) => key.split(" "))
        .filter(([guild]) => guild === guildId)
        .map(([, code = "", subjectId = ""]) => ({
          ...{ guild_id: guildId, feature: "alerts", code, subject_id: subjectId, detail: null },
          ...{ first_seen_at: now(), last_seen_at: now() },
        })),
    );
    spyOn(problemQueries, "reportProblem").mockImplementation(async (_, { guildId, code, subjectId }) => {
      db.problems.add(problemKey(guildId, code, subjectId));
    });
    spyOn(problemQueries, "clearProblems").mockImplementation(async (_, { guildId, code = "", subjectId }) => {
      db.problems.delete(problemKey(guildId, code, subjectId));
    });
  }

  return Object.assign(db, { install });
}

export type FakeDatabase = ReturnType<typeof createFakeDatabase>;
