import { DiscordApi } from "@repo/discord-api";
import { supabase } from "@repo/supabase";
import type { StatChannelKind } from "@repo/supabase/queries/discord/servers/stat-channels";
import { isBroadcasterLive } from "@repo/supabase/queries/stream/live-status";
import { TwitchApi } from "@repo/twitch-api";

/** What a channel shows, or what the streamer has to do before we know it. */
export type StatValue = { text: string } | { problem: "twitch_not_connected" | "twitch_login_expired" };

/** 12345 is "12,345". */
const format = (count: number | undefined): StatValue => {
  if (typeof count !== "number") throw new Error("An answer without a number for a statistics channel");
  return { text: count.toLocaleString("en-US") };
};

/** The number for one kind of channel. Throws when it can't be asked: that is never 0 or "Offline". */
export async function readStatValue(kind: string, guildId: string, broadcasterId: string | null): Promise<StatValue> {
  switch (kind as StatChannelKind) {
    case "members":
      return format((await new DiscordApi({ guildId }).guilds.getGuild()).approximate_member_count);
    case "followers":
      if (!broadcasterId) return { problem: "twitch_not_connected" };
      try {
        return format(await new TwitchApi(broadcasterId).followers.getFollowerCount());
      } catch (error) {
        // The streamer's login was already renewed when that was possible, so only a new sign-in helps.
        if ((error as { response?: { status?: number } }).response?.status === 401) return { problem: "twitch_login_expired" };
        throw error;
      }
    case "live":
      if (!broadcasterId) return { problem: "twitch_not_connected" };
      return { text: (await isBroadcasterLive(supabase, broadcasterId)) ? "Live" : "Offline" };
  }
}
