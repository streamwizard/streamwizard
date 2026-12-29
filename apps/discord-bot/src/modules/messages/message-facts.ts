import type { Guild } from "discord.js";
import type { PictureUrls } from "@repo/discord-message";
import { accountAssetsPrefix } from "@repo/storage/asset-key";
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

/** Sharp at the size a banner and an embed show it. A moving one stands still: it can't be drawn on a banner. */
export const PICTURE = { extension: "png", size: 256, forceStatic: true } as const;

/** The pictures any message in this server can have. A server without an icon has none. */
export const serverPictures = (guild: Guild): PictureUrls => ({ server: guild.iconURL(PICTURE) ?? undefined });

/** The media library of an account. A design can only use the pictures of whoever has the server. */
export const mediaBaseOf = (userId: string): string | undefined =>
  env.NEXT_PUBLIC_CDN_URL && `${env.NEXT_PUBLIC_CDN_URL.replace(/\/$/, "")}/${accountAssetsPrefix(userId)}`;
