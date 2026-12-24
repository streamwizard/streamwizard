import { DiscordAPIError, RESTJSONErrorCodes, type Client, type Guild } from "discord.js";
import { supabase } from "@repo/supabase";
import { listActiveServerIds } from "@repo/supabase/queries/discord/servers/servers";
import { addServerViewer } from "@repo/supabase/queries/discord/servers/viewers";
import { atMost } from "@/lib/at-most";
import { expectMissedMembers, inLine } from "./linked-viewers";

/** Over everybody who links at the moment, so the bot's other requests get through. */
const fiveAtOnce = atMost(5);

async function isMember(guild: Guild, discordUserId: string): Promise<boolean> {
  try {
    // From memory when the bot knows them.
    await guild.members.fetch(discordUserId);
    return true;
  } catch (error) {
    if (error instanceof DiscordAPIError && error.code === RESTJSONErrorCodes.UnknownMember) return false;
    throw error;
  }
}

/**
 * Somebody just linked their Twitch account: adds them to the streamers'
 * servers they are in already, and calls `onAdded` for each. A server that
 * couldn't be asked is compared with its whole member list within the hour;
 * this throws when there was one, after all the others are done.
 */
export async function addLinkedViewer(client: Client, discordUserId: string, onAdded: (guild: Guild) => void): Promise<void> {
  const everywhere = [...client.guilds.cache.values()];
  let active: ReadonlySet<string>;
  try {
    active = await listActiveServerIds(supabase);
  } catch (error) {
    for (const guild of everywhere) expectMissedMembers(guild);
    throw error;
  }

  const failed: unknown[] = [];
  const look = async (guild: Guild) => {
    try {
      // Asked while in line, so somebody who leaves in between isn't added after that.
      await inLine(guild, async () => {
        if ((await isMember(guild, discordUserId)) && (await addServerViewer(supabase, guild.id, discordUserId))) onAdded(guild);
      });
    } catch (error) {
      expectMissedMembers(guild);
      failed.push(error);
    }
  };
  await Promise.all(everywhere.filter(({ id }) => active.has(id)).map((guild) => fiveAtOnce(() => look(guild))));
  if (failed.length > 0) throw new Error(`Couldn't look for somebody who linked in ${failed.length} servers`, { cause: failed[0] });
}
