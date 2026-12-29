import { afterEach, beforeEach, mock, setSystemTime, spyOn } from "bun:test";
import { DiscordPermission } from "@repo/discord-api/permissions";
import type { AlertTargetPatch, DiscordAlertTarget } from "@repo/supabase/queries/discord/servers/alerts";
import type { Stream } from "@repo/types/helix";
import type { ChannelNow, LiveStream } from "@/modules/discord-servers/alerts/stream";
import { BOT_TOKEN as TOKEN } from "../posts.fixture";
import { createFakeDatabase } from "./database.fixture";
import { createFakeDiscord } from "./discord.fixture";

// An evening of streams, minute by minute: the real alerts with a database, a
// Discord and a Twitch in memory.

const START = Date.parse("2027-03-01T19:00:00.000Z");
export const OWN_SERVER = "900";
/** A channel that Twitch no longer knows. */
export const GONE_FROM_TWITCH = "gone";

mock.module("@/env", () => ({ env: { DISCORD_BOT_TOKEN: TOKEN, DISCORD_GUILD_ID: OWN_SERVER } }));
export const reported = mock((_error: unknown, _context: string) => {});
mock.module("@repo/sentry", () => ({ reportError: reported }));
mock.module("@repo/supabase", () => ({ supabase: {} }));
mock.module("@repo/twitch-api", () => ({
  TwitchApi: class {
    search = {
      lookupGame: async (id: string) => ({ id, box_art_url: `https://static-cdn.jtvnw.net/ttv-boxart/${id}-{width}x{height}.jpg` }),
      lookupUser: async (id: string) => (id === GONE_FROM_TWITCH ? null : { login: "ann", display_name: "Ann", profile_image_url: "" }),
    };
  },
}));

const { supabase } = await import("@repo/supabase");
const userQueries = await import("@repo/supabase/queries/users/user");
const alertQueries = await import("@repo/supabase/queries/discord/servers/alerts");
const pace = await import("@/modules/discord-servers/discord-pace");
const posting = await import("@/modules/discord-servers/posting");
const { announceLive } = await import("./announce");
const { endLive, forgetStreams } = await import("./end");
const { createAlertPoll } = await import("./poller");
const { handleAlertPosts } = await import("./posts");
const { updateLive } = await import("./update");

const minute = (at: number) => new Date(START + at * 60_000);

/** Ann's stream, started at a minute of the evening. */
export const stream = (streamId: string, startedAt = 0, values: Partial<LiveStream> = {}): LiveStream => ({
  broadcasterId: "ann",
  login: "ann",
  name: "Ann",
  streamId,
  startedAt: minute(startedAt),
  title: "Chess night",
  categoryId: "42",
  category: "Chess",
  ...values,
});

const inHelix = (live: LiveStream) =>
  ({
    id: live.streamId,
    user_id: live.broadcasterId,
    user_login: live.login,
    user_name: live.name,
    started_at: live.startedAt.toISOString().replace(".000Z", "Z"),
    title: live.title ?? "",
    game_id: live.categoryId ?? "",
    game_name: live.category ?? "",
  }) as Stream;

/** Sets up each test of the file. Everything in it is new for every test. */
export function setUpEvening() {
  const realFetch = globalThis.fetch;
  const evening = {
    db: createFakeDatabase(),
    discord: createFakeDiscord(),
    /** What Twitch's list of streams answers. An error: Twitch is down. */
    onTwitch: [] as LiveStream[] | Error,
    /** What a streamer's own login sees of their channel. Null: no StreamWizard account. An error: the login doesn't work. */
    own: null as { stream: LiveStream | null } | Error | null,

    /** Sets the clock to a minute of the evening. */
    at: (time: number) => void setSystemTime(minute(time)),
    follow: (guildId: string, values: Partial<DiscordAlertTarget> = {}): DiscordAlertTarget => {
      const target: DiscordAlertTarget = {
        ...{ id: `target-${guildId}`, guild_id: guildId, channel_id: `c${guildId}`, is_own: false, enabled: true, send_to_followers: false },
        ...{ broadcaster_id: "ann", broadcaster_login: "ann", broadcaster_name: "Ann", avatar_url: null },
        ...{ text: "{streamer} is live!", ping: "everyone", on_end: "update", post_from: minute(-60).toISOString() },
        ...{ created_at: minute(-60).toISOString(), updated_at: minute(-60).toISOString(), ...values },
      };
      evening.db.targets.push(target);
      return target;
    },
    /** The streamer changes an alert on the dashboard. */
    changeTarget: ({ guild_id, id }: DiscordAlertTarget, patch: AlertTargetPatch) =>
      alertQueries.updateAlertTarget(supabase, guild_id, id, patch),
    /** stream.online. */
    goesLive: (live: LiveStream) => announceLive(live),
    /** channel.update. */
    changes: (channel: Partial<ChannelNow>) => updateLive({ ...stream("any"), ...channel }),
    /** stream.offline. */
    stops: (streamId: string | null, at: number, broadcasterId = "ann") => endLive({ broadcasterId, streamId, endedAt: minute(at) }),
    /** The job that sends again and ends. */
    work: () => handleAlertPosts(),
    /** The poll of one process. Each one counts for itself. */
    newPoll: () =>
      createAlertPoll({
        listStreams: async (ids) => {
          if (evening.onTwitch instanceof Error) throw evening.onTwitch;
          return evening.onTwitch.filter((live) => ids.includes(live.broadcasterId)).map(inHelix);
        },
        getOwnStream: async () => {
          if (evening.own instanceof Error) throw evening.own;
          return evening.own?.stream ? inHelix(evening.own.stream) : undefined;
        },
      }),
    /** The messages in a server's channel. */
    messages: (guildId: string) => evening.discord.in(`c${guildId}`),
    /** The one message there. */
    message: (guildId: string) => {
      const [message, ...others] = evening.messages(guildId);
      if (!message || others.length > 0) throw new Error(`${others.length + (message ? 1 : 0)} messages in server ${guildId}`);
      return message;
    },
    /** A busy moment: nobody gets a turn to ask Discord until `release`. */
    holdTurns: () => {
      const { promise, resolve } = Promise.withResolvers<boolean>();
      spyOn(pace, "takeTurn").mockReturnValue(promise);
      return { release: () => resolve(true) };
    },
    /** A process that stops while it posts, before or after Discord got the message. Its work never gets any further. */
    crashWhilePosting: async (live: LiveStream, how: "ignored" | "lost") => {
      evening.discord.rules.instead = () => how;
      void announceLive(live);
      await evening.discord.stuck;
      evening.discord.rules.instead = () => null;
    },
  };

  beforeEach(() => {
    process.env.DISCORD_BOT_TOKEN = TOKEN;
    evening.at(0);
    Object.assign(evening, { db: createFakeDatabase(), discord: createFakeDiscord(), onTwitch: [], own: null });
    evening.discord.rules.permissions = String(DiscordPermission.MentionEveryone | DiscordPermission.ReadMessageHistory);
    evening.db.install();
    globalThis.fetch = ((url: string, init?: RequestInit) => evening.discord.answer(url, init)) as typeof fetch;
    spyOn(userQueries, "getTwitchIntegrationByBroadcasterId").mockImplementation(
      async () => ({ data: evening.own ? { user_id: "u1" } : null, error: null }) as never,
    );
    spyOn(pace, "takeTurn").mockResolvedValue(true);
    posting.resetPostingPauses();
    forgetStreams();
    reported.mockClear();
  });
  afterEach(() => {
    mock.restore();
    setSystemTime();
    globalThis.fetch = realFetch;
    delete process.env.DISCORD_BOT_TOKEN;
  });
  return evening;
}
