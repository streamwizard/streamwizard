import "server-only";

import type { DiscordServer } from "@repo/supabase/queries/discord/servers/servers";
import type { AlertFacts } from "@repo/discord-message/alerts";
import { listAlertTargets } from "@repo/supabase/queries/discord/servers/alerts";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { reportError } from "@repo/sentry";
import { TwitchApi } from "@repo/twitch-api";
import { ActionError } from "@/lib/action-error";
import { countLookup } from "@/lib/twitch/lookup-limits";

export type AlertChannel = Pick<AlertFacts, "login" | "name" | "avatarUrl">;

const CHANNEL_GONE = "Twitch doesn't know that channel any more. Search for it again.";
const NOT_ANSWERING = "Twitch didn't answer, so we couldn't look up that channel. Try again in a minute.";

/** The longest address the database keeps. */
const AVATAR_MAX = 500;

/** A channel as Twitch has it now. What the browser says about it is never used: only its id. */
export async function lookUpChannel(userId: string, broadcasterId: string): Promise<AlertChannel> {
  countLookup(userId);
  let user;
  try {
    user = await new TwitchApi().search.lookupUser(broadcasterId);
  } catch (error) {
    reportError(error, "discord.alert-channel");
    throw new ActionError(NOT_ANSWERING);
  }
  if (!user) throw new ActionError(CHANNEL_GONE);
  const avatar = user.profile_image_url;
  return { login: user.login, name: user.display_name, avatarUrl: avatar && avatar.length <= AVATAR_MAX ? avatar : null };
}

/** For a test post: a channel that has an alert here is known already. */
export async function channelForTest(server: DiscordServer, broadcasterId: string): Promise<AlertChannel> {
  const saved = (await listAlertTargets(supabaseAdmin, server.guild_id)).find((target) => target.broadcaster_id === broadcasterId);
  if (!saved) return lookUpChannel(server.user_id, broadcasterId);
  return { login: saved.broadcaster_login, name: saved.broadcaster_name, avatarUrl: saved.avatar_url };
}
