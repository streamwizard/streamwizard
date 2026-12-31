import {
  DiscordUnknownMessageError,
  editDiscordChannelMessage,
  sendDiscordChannelMessage,
  type DiscordMessagePayload,
} from "@repo/discord-api";
import { WIZARD_PURPLE } from "@repo/discord-message";
import { reportBroadcasterError } from "@repo/supabase/queries/users/broadcaster-error";
import { supabase } from "@repo/supabase";
import {
  getLatestLivePost,
  insertLivePost,
  markLivePostEnded,
  reviveLivePost,
  updateLivePostDetails,
  type DiscordLivePost,
} from "@repo/supabase/queries/discord/live";
import { getLiveStream } from "@repo/supabase/queries/stream/live-status";
import { getUserIdentity } from "@repo/supabase/queries/users/identity";
import type { Stream } from "@repo/types/helix";
import { liveEnv, type LiveTarget } from "@/modules/discord-live/target";

// Go-live posts in the StreamWizard Discord (SW-336). stream.online posts one
// embed in the guild's live channel for a broadcaster with Discord linked who
// hasn't switched it off; channel.update keeps the title and game current;
// stream.offline edits the message to say the stream ended. Nobody is ever
// pinged: the streamer is named with a silent mention. rest-api talks to
// Discord REST directly: stream.online only reaches this webhook, never the
// bot's conduit.
//
// All three entry points swallow everything. A Discord hiccup must never touch
// the rest of the stream pipeline, so the handlers call them un-awaited. The
// live role (discord-live-role.ts) shares the target resolution in
// discord-live-target.ts.

/**
 * A stream that drops and comes back inside this window edits the existing
 * message instead of posting again, so a flaky connection doesn't spam the
 * channel.
 */
export const LIVE_POST_COOLDOWN_MS = 10 * 60_000;

const twitchUrl = (login: string) => `https://twitch.tv/${login}`;

/** Helix thumbnail with the size placeholders filled and a cache-buster per stream. */
function thumbnailUrl(template: string, startedAt: string): string | null {
  if (!template) return null;
  const url = template.replace("{width}", "1280").replace("{height}", "720");
  return `${url}?t=${Date.parse(startedAt) || Date.now()}`;
}

/** Same preview Helix hands out, rebuilt from the login when the stream object isn't at hand. */
function thumbnailUrlForLogin(login: string, startedAt: string): string {
  return `https://static-cdn.jtvnw.net/previews-ttv/live_user_${login}-1280x720.jpg?t=${Date.parse(startedAt) || Date.now()}`;
}

/** "2h 13m", "48m", "under a minute". */
export function formatStreamDuration(startedAt: string, endedAt: string): string {
  const minutes = Math.max(0, Math.round((Date.parse(endedAt) - Date.parse(startedAt)) / 60_000));
  if (minutes < 1) return "under a minute";
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${rest}m`;
  return rest === 0 ? `${hours}h` : `${hours}h ${rest}m`;
}

export interface LiveEmbedInput {
  userLogin: string;
  userName: string;
  title: string | null;
  gameName: string | null;
  startedAt: string;
  thumbnailUrl: string | null;
}

/**
 * The "live now" message. The mention renders as the streamer's name but
 * notifies nobody: allowed_mentions is empty on purpose.
 */
export function buildLiveMessage(stream: LiveEmbedInput, { discordUserId }: { discordUserId: string }): DiscordMessagePayload {
  const url = twitchUrl(stream.userLogin);
  return {
    content: `<@${discordUserId}> is live`,
    allowed_mentions: { parse: [] },
    embeds: [
      {
        title: stream.title || "Live now",
        url,
        color: WIZARD_PURPLE,
        author: { name: stream.userName, url },
        fields: [{ name: "Game", value: stream.gameName || "No game set" }],
        ...(stream.thumbnailUrl ? { image: { url: stream.thumbnailUrl } } : {}),
        footer: { text: "Live on Twitch" },
        timestamp: stream.startedAt,
      },
    ],
  };
}

/** The same message after the stream ended: no thumbnail, and a duration when its end is known. */
export function buildEndedMessage(
  stream: LiveEmbedInput,
  { discordUserId, endedAt }: { discordUserId: string; endedAt: string | null },
): DiscordMessagePayload {
  const url = twitchUrl(stream.userLogin);
  return {
    content: `<@${discordUserId}> was live`,
    allowed_mentions: { parse: [] },
    embeds: [
      {
        title: stream.title || "Stream ended",
        url,
        color: WIZARD_PURPLE,
        author: { name: stream.userName, url },
        fields: [{ name: "Game", value: stream.gameName || "No game set" }],
        footer: { text: endedAt ? `Ended. Streamed for ${formatStreamDuration(stream.startedAt, endedAt)}` : "Ended" },
        timestamp: stream.startedAt,
      },
    ],
  };
}

const fromStream = (stream: Stream): LiveEmbedInput => ({
  userLogin: stream.user_login,
  userName: stream.user_name,
  title: stream.title || null,
  gameName: stream.game_name || null,
  startedAt: stream.started_at,
  thumbnailUrl: thumbnailUrl(stream.thumbnail_url, stream.started_at),
});

const fromPost = (post: DiscordLivePost): LiveEmbedInput => ({
  userLogin: post.user_login,
  userName: post.user_name,
  title: post.title,
  gameName: post.game_name,
  startedAt: post.started_at,
  thumbnailUrl: null,
});

/**
 * Posts the go-live message for a stream that Helix confirmed, or refreshes
 * the previous one when the stream came back within the cooldown. The target
 * is resolved once by the caller, for the post and the live role. Resolves to
 * what happened, mainly for tests; never throws.
 */
export async function postGoLive(
  stream: Stream,
  target: LiveTarget | null,
): Promise<"posted" | "revived" | "skipped"> {
  try {
    if (!target) return "skipped";

    const { settings, preferences, discordUserId, userId } = target;
    if (!settings.live_enabled || !settings.live_channel_id) return "skipped";

    // On by default: only an explicit false opts out.
    if (preferences?.discord_live_notifications === false) return "skipped";

    const payload = buildLiveMessage(fromStream(stream), { discordUserId });

    const latest = await getLatestLivePost(supabase, stream.user_id);
    if (latest && Date.now() - Date.parse(latest.posted_at) < LIVE_POST_COOLDOWN_MS) {
      try {
        await editDiscordChannelMessage(latest.channel_id, latest.message_id, payload);
        await reviveLivePost(supabase, latest.id, {
          stream_id: stream.id,
          started_at: stream.started_at,
          title: stream.title || null,
          game_name: stream.game_name || null,
        });
        return "revived";
      } catch (error) {
        // Someone deleted the earlier post: fall through and post a new one.
        if (!(error instanceof DiscordUnknownMessageError)) throw error;
      }
    }

    const { id } = await sendDiscordChannelMessage(settings.live_channel_id, payload);
    await insertLivePost(supabase, {
      broadcaster_id: stream.user_id,
      user_id: userId,
      stream_id: stream.id,
      channel_id: settings.live_channel_id,
      message_id: id,
      title: stream.title || null,
      game_name: stream.game_name || null,
      user_login: stream.user_login,
      user_name: stream.user_name,
      started_at: stream.started_at,
    });
    return "posted";
  } catch (error) {
    reportBroadcasterError(supabase, error, "eventsub.stream-online.discord-live", stream.user_id, { streamId: stream.id });
    return "skipped";
  }
}

/**
 * Keeps the open go-live post in step with the channel's title and category
 * (channel.update). Nothing to do when there is no open post, its stream is
 * over or nothing changed. Never throws.
 */
export async function refreshGoLive(
  broadcasterId: string,
  update: { title: string; categoryName: string },
): Promise<"refreshed" | "skipped"> {
  try {
    if (!liveEnv()) return "skipped";

    const latest = await getLatestLivePost(supabase, broadcasterId);
    if (!latest || latest.ended_at) return "skipped";

    const title = update.title || null;
    const gameName = update.categoryName || null;
    if (title === latest.title && gameName === latest.game_name) return "skipped";
    const live = await getLiveStream(supabase, broadcasterId);
    if (live?.streamId !== latest.stream_id) return "skipped";

    const identity = latest.user_id ? await getUserIdentity(supabase, { userId: latest.user_id }) : null;
    const discordUserId = identity?.discord?.userId;

    try {
      const payload = buildLiveMessage(
        { ...fromPost(latest), title, gameName, thumbnailUrl: thumbnailUrlForLogin(latest.user_login, latest.started_at) },
        { discordUserId: discordUserId ?? "" },
      );
      if (!discordUserId) delete payload.content;
      await editDiscordChannelMessage(latest.channel_id, latest.message_id, payload);
    } catch (error) {
      // Deleted in Discord: leave it, stream.offline closes the row.
      if (!(error instanceof DiscordUnknownMessageError)) throw error;
    }
    await updateLivePostDetails(supabase, latest.id, { title, game_name: gameName });
    return "refreshed";
  } catch (error) {
    reportBroadcasterError(supabase, error, "eventsub.channel-update.discord-live", broadcasterId);
    return "skipped";
  }
}

/**
 * Changes the message to say that the stream is over and closes the row. A
 * message that was deleted in Discord is simply closed in the database. Throws
 * when Discord doesn't take the change: the row stays open, and the sweep
 * (post-sweeper.ts) tries again.
 */
export async function endLivePost(post: DiscordLivePost, endedAt: string | null): Promise<void> {
  const identity = post.user_id ? await getUserIdentity(supabase, { userId: post.user_id }) : null;
  const discordUserId = identity?.discord?.userId;

  try {
    // Without a Discord id to name, keep the content as it was posted.
    const payload = buildEndedMessage(fromPost(post), { discordUserId: discordUserId ?? "", endedAt });
    if (!discordUserId) delete payload.content;
    await editDiscordChannelMessage(post.channel_id, post.message_id, payload);
  } catch (error) {
    if (!(error instanceof DiscordUnknownMessageError)) throw error;
  }
  await markLivePostEnded(supabase, post.id, endedAt ?? new Date().toISOString());
}

/** Marks the broadcaster's open go-live post as ended. Never throws. */
export async function endGoLive(broadcasterId: string, endedAt = new Date().toISOString()): Promise<"ended" | "skipped"> {
  try {
    if (!liveEnv()) return "skipped";

    const latest = await getLatestLivePost(supabase, broadcasterId);
    if (!latest || latest.ended_at) return "skipped";

    await endLivePost(latest, endedAt);
    return "ended";
  } catch (error) {
    reportBroadcasterError(supabase, error, "eventsub.stream-offline.discord-live", broadcasterId);
    return "skipped";
  }
}
