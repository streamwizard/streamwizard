import "server-only";

import { DiscordApi, type DiscordUser } from "@repo/discord-api";
import { reportError } from "@repo/sentry";
import { TtlCache } from "@repo/ttl-cache";
import type { ExampleMember } from "@/lib/discord/welcome/message";
import { env } from "@/lib/env";

/** By Discord id. Short enough that a new profile picture shows up soon. */
const members = new TtlCache<ExampleMember>({ ttlMs: 10 * 60_000, maxEntries: 5000 });

/** The page doesn't wait longer for this. An answer that comes later is there on the next visit. */
const MAX_WAIT_MS = 1500;

const DISCORD_EPOCH = 1_420_070_400_000;
const CDN = "https://cdn.discordapp.com";

function toMember({ id, username, global_name, avatar }: DiscordUser): ExampleMember {
  // An id starts with the time it was made. Without a picture Discord picks one of its own by that same number.
  const made = BigInt(id) >> BigInt(22);
  return {
    userId: id,
    userName: global_name || username,
    accountName: username,
    accountCreated: Number(made) + DISCORD_EPOCH,
    avatarUrl: avatar ? `${CDN}/avatars/${id}/${avatar}.png?size=256` : `${CDN}/embed/avatars/${made % BigInt(6)}.png`,
  };
}

/**
 * The account that added the bot, to show the join message with: the same one
 * "Send a test" uses. We don't save names or pictures, so Discord is asked.
 * Null when it has no answer in time: the preview then shows a made-up member. Never rejects.
 */
export async function readExampleMember(guildId: string, userId: string | null): Promise<ExampleMember | null> {
  if (!userId) return null;
  const asked = members
    .fetch(userId, async () => {
      const user = await new DiscordApi({ guildId, botToken: env.DISCORD_BOT_TOKEN }).guilds.getUser(userId);
      return user && toMember(user);
    })
    .catch((error: unknown) => {
      // The page works without it.
      reportError(error, "discord.welcome.example", { guildId });
      return null;
    });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tooLate = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), MAX_WAIT_MS);
  });
  return Promise.race([asked, tooLate]).finally(() => clearTimeout(timer));
}

/** For tests. */
export const forgetExampleMembers = (): void => members.clear();
