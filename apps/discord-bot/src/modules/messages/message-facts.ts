import type { Guild } from "discord.js";
import { supabase } from "@repo/supabase";
import { getUserIdentity } from "@repo/supabase/queries/users/identity";
import { env } from "@/lib/env";
import type { MessageFacts } from "@/modules/messages/fill-message";

/** What the variables of a message in this server stand for. `userId`: the account the server belongs to. */
export async function readMessageFacts(guild: Guild, userId: string): Promise<MessageFacts> {
  const identity = await getUserIdentity(supabase, { userId });
  return {
    serverName: guild.name,
    memberCount: guild.memberCount,
    streamer: identity?.twitch ? { name: identity.twitch.username } : null,
  };
}

/** Where the banners of a server's messages are. A design can't use the uploads of another server. */
export const bannerBaseOf = (guildId: string): string | undefined =>
  env.NEXT_PUBLIC_CDN_URL && `${env.NEXT_PUBLIC_CDN_URL.replace(/\/$/, "")}/discord-banners/${guildId}`;
