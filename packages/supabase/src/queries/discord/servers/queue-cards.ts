import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../../types/supabase";

type DBClient = SupabaseClient<Database>;

/** The message with the Join button of the viewer queue, in a Discord server. */
export type QueueCard = { channelId: string; messageId: string };
/** One that shows an old queue. `userId`: whose queue it is. */
export type OldQueueCard = QueueCard & { guildId: string; userId: string };
/** Somebody who joined in Discord, and whose turn it is. */
export type DiscordQueueTurn = { userId: string; guildId: string; discordUserId: string };

/** The cards of these servers, by server. */
export async function listQueueCards(client: DBClient, guildIds: string[]): Promise<Map<string, QueueCard>> {
  if (guildIds.length === 0) return new Map();
  const { data, error } = await client.from("discord_queue_cards").select("guild_id, channel_id, message_id").in("guild_id", guildIds);
  if (error) throw error;
  return new Map(data.map((row) => [row.guild_id, { channelId: row.channel_id, messageId: row.message_id }]));
}

/** It is drawn once more after this, so it never keeps an old queue. */
export async function saveQueueCard(client: DBClient, guildId: string, { channelId, messageId }: QueueCard): Promise<void> {
  const { error } = await client.from("discord_queue_cards").upsert({ guild_id: guildId, channel_id: channelId, message_id: messageId, shows: null }, { onConflict: "guild_id" });
  if (error) throw error;
}

/** `messageId`: only while it is still this message, because another one can have come in its place. */
export async function forgetQueueCard(client: DBClient, guildId: string, messageId?: string): Promise<void> {
  const cards = client.from("discord_queue_cards").delete().eq("guild_id", guildId);
  const { error } = await (messageId === undefined ? cards : cards.eq("message_id", messageId));
  if (error) throw error;
}

/** Changes with everything in the queue. Null when it was never opened. */
export async function queueVersion(client: DBClient, userId: string): Promise<string | null> {
  const { data, error } = await client.from("viewer_queues").select("updated_at").eq("user_id", userId).maybeSingle();
  if (error) throw error;
  return data?.updated_at ?? null;
}

/** The ones that have to be drawn again. Each comes back after 10 seconds, until markQueueCardDrawn() says with which version it was. */
export async function claimOldQueueCards(client: DBClient): Promise<OldQueueCard[]> {
  const { data, error } = await client.rpc("claim_discord_queue_cards");
  if (error) throw error;
  return data.map((row) => ({ guildId: row.guild_id, userId: row.user_id, channelId: row.channel_id, messageId: row.message_id }));
}

export async function markQueueCardDrawn(client: DBClient, { guildId, messageId }: OldQueueCard, shows: string | null): Promise<void> {
  const { error } = await client.from("discord_queue_cards").update({ shows }).eq("guild_id", guildId).eq("message_id", messageId);
  if (error) throw error;
}

/** Not before then, for one that can't be reached now. */
export async function postponeQueueCard(client: DBClient, { guildId, messageId }: OldQueueCard, until: Date): Promise<void> {
  const { error } = await client.from("discord_queue_cards").update({ draw_after: until.toISOString() }).eq("guild_id", guildId).eq("message_id", messageId);
  if (error) throw error;
}

/** Whose turn it is now, for who joined in Discord. Gives everybody once. */
export async function claimDiscordQueueTurns(client: DBClient): Promise<DiscordQueueTurn[]> {
  const { data, error } = await client.rpc("claim_discord_queue_turns");
  if (error) throw error;
  return data.map((row) => ({ userId: row.user_id, guildId: row.guild_id, discordUserId: row.discord_user_id }));
}
