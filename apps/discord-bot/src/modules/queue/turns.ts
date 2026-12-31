import { type Client, DiscordAPIError, escapeMarkdown, RESTJSONErrorCodes } from "discord.js";
import { supabase } from "@repo/supabase";
import { claimDiscordQueueTurns, listQueueCards } from "@repo/supabase/queries/discord/servers/queue-cards";
import { atMost } from "@/lib/at-most";
import { isMessageChannel } from "@/lib/channel-checks";
import { getServerAccess } from "@/modules/servers/access";

// "It's your turn" for who joined the queue in Discord: a private message, or a
// line under the card for who doesn't take those. The database gives everybody
// once per turn, so nobody hears it twice.

type OnError = (error: unknown, guildId: string) => void;

const SENT_AT_ONCE = 5;

/** Discord says no: they take no private messages from this server or this bot. */
async function tellPrivately(client: Client<true>, discordUserId: string, content: string): Promise<boolean> {
  try {
    await client.users.send(discordUserId, { content, allowedMentions: { parse: [] } });
    return true;
  } catch (error) {
    if (error instanceof DiscordAPIError && (error.code === RESTJSONErrorCodes.CannotSendMessagesToThisUser || error.status === 403)) return false;
    throw error;
  }
}

async function tellServer(client: Client<true>, guildId: string, people: string[], onError: OnError): Promise<void> {
  const guild = client.guilds.cache.get(guildId);
  const access = await getServerAccess(guildId);
  // A turn is given out once, so also while Discord has a fault in this server: a private message doesn't go through it.
  if (!guild || access.kind !== "active") return;

  const send = atMost(SENT_AT_ONCE);
  const text = `It's your turn to play in **${escapeMarkdown(access.server.server.name)}**. Get ready!`;
  const missed: string[] = [];
  await Promise.all(
    people.map((id) =>
      send(async () => {
        const heard = await tellPrivately(client, id, text).catch((error: unknown) => {
          onError(error, guildId);
          return false;
        });
        if (!heard) missed.push(id);
      }),
    ),
  );
  if (missed.length === 0) return;

  const card = (await listQueueCards(supabase, [guildId])).get(guildId);
  if (!card) return;
  try {
    const channel = await guild.channels.fetch(card.channelId);
    const pings = missed.map((id) => `<@${id}>`).join(" ");
    if (isMessageChannel(channel)) await channel.send({ content: `${pings} It's your turn. Get ready!`, allowedMentions: { users: missed } });
  } catch (error) {
    // A 403 is a channel the bot may not post in any more. The dashboard's own list shows who is up.
    if (!(error instanceof DiscordAPIError && (error.status === 403 || error.status === 404))) throw error;
  }
}

/** Everybody whose turn it is and who didn't hear it yet. `onError`: for one server that failed, the others go on. */
export async function tellTurns(client: Client<true>, onError: OnError): Promise<void> {
  const byServer = new Map<string, string[]>();
  for (const { guildId, discordUserId } of await claimDiscordQueueTurns(supabase)) byServer.set(guildId, [...(byServer.get(guildId) ?? []), discordUserId]);
  await Promise.all([...byServer].map(([guildId, people]) => tellServer(client, guildId, people, onError).catch((error: unknown) => onError(error, guildId))));
}
