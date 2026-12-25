import "server-only";

import { DiscordApi, type DiscordUser } from "@repo/discord-api";
import { reportError } from "@repo/sentry";
import { TtlCache } from "@repo/ttl-cache";
import { env } from "@/lib/env";

/** By Discord id. Null: Discord doesn't know them any more. People rarely change their name, and nobody minds an old one here for a while. */
const names = new TtlCache<string>({ ttlMs: 60 * 60_000, maxEntries: 5000 });

/** People asked for one by one per visit: a server can have links of hundreds of them. */
const MAX_ONE_BY_ONE = 10;

const remember = ({ id, global_name, username }: DiscordUser): void => names.set(id, global_name || username);

/**
 * What the people who made invite links are called in Discord, by their id. We
 * don't save names, so they are asked when the page is opened: first with
 * Discord's list of the server's links, which has them all at once
 * (`mayList`: the bot can read it), then a few who aren't in it because their
 * link is gone. Whoever has no answer is left out. Never throws.
 */
export async function readInviterNames(
  guildId: string,
  userIds: readonly string[],
  { mayList }: { mayList: boolean },
): Promise<Map<string, string>> {
  const wanted = [...new Set(userIds)];
  const notAsked = () => wanted.filter((id) => names.get(id) === undefined);

  try {
    const { guilds, invites } = new DiscordApi({ guildId, botToken: env.DISCORD_BOT_TOKEN });
    if (mayList && notAsked().length > 0) {
      for (const { inviter } of await invites.list()) if (inviter) remember(inviter);
    }
    const oneByOne = notAsked().slice(0, MAX_ONE_BY_ONE);
    await Promise.all(
      oneByOne.map(async (id) => {
        const user = await guilds.getUser(id);
        if (user) remember(user);
        else names.set(id, null);
      }),
    );
  } catch (error) {
    // The page works without them.
    reportError(error, "discord.invites.names", { guildId });
  }

  const known = new Map<string, string>();
  for (const id of wanted) {
    const name = names.get(id);
    if (name) known.set(id, name);
  }
  return known;
}

/** For tests. */
export const forgetInviterNames = (): void => names.clear();
