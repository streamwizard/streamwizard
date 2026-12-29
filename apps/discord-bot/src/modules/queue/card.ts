import { ActionRowBuilder, type BaseMessageOptions, ButtonBuilder, ButtonStyle, type Client, DiscordAPIError, escapeMarkdown, MessageFlags, RESTJSONErrorCodes } from "discord.js";
import { breakMentions } from "@repo/discord-api/mentions";
import { supabase } from "@repo/supabase";
import { getViewerQueue, listPlayers, listWaiting, type Player, type ViewerQueue, type WaitingViewer } from "@repo/supabase/queries/commands/viewer-queue";
import {
  claimOldQueueCards,
  forgetQueueCard,
  listQueueCards,
  markQueueCardDrawn,
  type OldQueueCard,
  postponeQueueCard,
  queueVersion,
  saveQueueCard,
} from "@repo/supabase/queries/discord/servers/queue-cards";
import { nameList } from "@repo/workflows/lib/names";
import { cutText } from "@repo/workflows/lib/text";
import { isMessageChannel } from "@/lib/channel-checks";
import { createPlacedMessage } from "@/modules/messages/placed-message";
import { getServerAccess } from "@/modules/servers/access";

// The message with the Join and Leave buttons of the viewer queue, and who is
// next. The database says which ones show an old queue, each at most every 10
// seconds (claim_discord_queue_cards), so a rush is a few edits.

export const QUEUE_IDS = { join: "queue:join", leave: "queue:leave", form: "queue:name" } as const;

/** Who is next, by name. The rest is a number. */
const SHOWN = 10;
const NAME_MAX = 40;
const PLAYING_MAX = 600;
/** For one the bot can't change now: its permissions were taken away, or Discord has an outage there. */
const LOOK_AGAIN_MS = 5 * 60_000;

/** A name somebody picked themselves: it stays the way they wrote it, and doesn't look like a ping. */
const plain = (name: string): string => breakMentions(escapeMarkdown(cutText(name, NAME_MAX)));

type Shown = { queue: Pick<ViewerQueue, "is_open">; waiting: readonly Pick<WaitingViewer, "name">[]; playing: readonly Pick<Player, "name">[] };

export function cardText({ queue, waiting, playing }: Shown): string {
  const parts = [`## Play along\n${queue.is_open ? "The queue is open. Press Join to get in." : "The queue is closed right now."}`];
  if (playing.length > 0) parts.push(`**Playing now**\n${nameList(playing.map(({ name }) => plain(name)), PLAYING_MAX)}`);
  if (waiting.length > 0) {
    const names = waiting.slice(0, SHOWN).map(({ name }, index) => `${index + 1}. ${plain(name)}`);
    if (waiting.length > SHOWN) names.push(`and ${waiting.length - SHOWN} more`);
    parts.push(`**Next up**\n${names.join("\n")}`);
  } else if (queue.is_open) parts.push("Nobody waits yet.");
  return parts.join("\n\n");
}

export const joinButton = (label = "Join"): ButtonBuilder => new ButtonBuilder().setCustomId(QUEUE_IDS.join).setLabel(label).setStyle(ButtonStyle.Success);

async function cardOf(userId: string): Promise<BaseMessageOptions> {
  const queue = await getViewerQueue(supabase, userId);
  const [waiting, playing] = await Promise.all([listWaiting(supabase, userId), queue.round === 0 ? [] : listPlayers(supabase, userId, queue.round)]);
  const leave = new ButtonBuilder().setCustomId(QUEUE_IDS.leave).setLabel("Leave").setStyle(ButtonStyle.Secondary);
  return {
    content: cardText({ queue, waiting, playing }),
    components: [
      new ActionRowBuilder<ButtonBuilder>().addComponents(joinButton().setDisabled(!queue.is_open), leave.setDisabled(!queue.is_open && waiting.length + playing.length === 0)),
    ],
    allowedMentions: { parse: [] },
  };
}

/** Posts the card, moves it, or takes it away. */
export const placeQueueCard = createPlacedMessage({
  name: "queue-card",
  async message(guildId) {
    const access = await getServerAccess(guildId);
    if (access.kind !== "active") throw new Error("A server the bot is paused in asked for its queue message");
    return { ...(await cardOf(access.server.server.user_id)), flags: MessageFlags.SuppressEmbeds };
  },
  read: async (guildId) => (await listQueueCards(supabase, [guildId])).get(guildId) ?? null,
  save: (guildId, posted) => (posted ? saveQueueCard(supabase, guildId, posted) : forgetQueueCard(supabase, guildId)),
});

const GONE = new Set<number | string>([RESTJSONErrorCodes.UnknownMessage, RESTJSONErrorCodes.UnknownChannel]);
const NOT_ALLOWED = new Set<number | string>([RESTJSONErrorCodes.MissingAccess, RESTJSONErrorCodes.MissingPermissions]);

/** Brings one card up to date. Throws when Discord or the database is away: the card comes back in 10 seconds. */
async function draw(client: Client<true>, card: OldQueueCard): Promise<void> {
  const later = () => postponeQueueCard(supabase, card, new Date(Date.now() + LOOK_AGAIN_MS));
  const guild = client.guilds.cache.get(card.guildId);
  if (!guild?.available || (await getServerAccess(card.guildId)).kind !== "active") return later();

  // First: what changes while this is drawn is for the next time.
  const version = await queueVersion(supabase, card.userId);
  const message = await cardOf(card.userId);
  try {
    const channel = await guild.channels.fetch(card.channelId);
    if (isMessageChannel(channel)) await channel.messages.edit(card.messageId, message);
  } catch (error) {
    const code = error instanceof DiscordAPIError ? error.code : "";
    if (GONE.has(code)) return forgetQueueCard(supabase, card.guildId, card.messageId);
    if (NOT_ALLOWED.has(code)) return later();
    throw error;
  }
  await markQueueCardDrawn(supabase, card, version);
}

/** All cards that show an old queue. `onError`: for one that failed, the others go on. */
export async function drawOldCards(client: Client<true>, onError: (error: unknown, guildId: string) => void): Promise<void> {
  const cards = await claimOldQueueCards(supabase);
  await Promise.all(cards.map((card) => draw(client, card).catch((error: unknown) => onError(error, card.guildId))));
}
