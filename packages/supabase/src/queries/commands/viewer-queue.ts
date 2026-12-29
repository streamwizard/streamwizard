import { OVERLAY_QUEUE_NEXT, type OverlayQueue, QUEUE_DEFAULTS } from "@repo/schemas/viewer-queue";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";

type DBClient = SupabaseClient<Database>;
type Row = Database["public"]["Tables"]["viewer_queues"]["Row"];

const SETTINGS = "players_per_game, max_waiting, ask_game_name, new_first, subs_first, turn_text";

export type QueueSettings = Pick<Row, "players_per_game" | "max_waiting" | "ask_game_name" | "new_first" | "subs_first" | "turn_text">;
/** `round`: whoever was taken in it is playing now. */
export type ViewerQueue = QueueSettings & Pick<Row, "is_open" | "round">;

/** How it starts for an account that never opened one. */
const UNUSED: ViewerQueue = { ...QUEUE_DEFAULTS, is_open: false, round: 0 };

export async function getViewerQueue(client: DBClient, userId: string): Promise<ViewerQueue> {
  const { data, error } = await client.from("viewer_queues").select(`${SETTINGS}, is_open, round`).eq("user_id", userId).maybeSingle();
  if (error) throw error;
  return data ?? UNUSED;
}

export async function saveQueueSettings(client: DBClient, userId: string, settings: QueueSettings): Promise<void> {
  const { error } = await client.from("viewer_queues").upsert({ ...settings, user_id: userId });
  if (error) throw error;
}

/** Opens or closes it. False when it was like that already. */
export async function setQueueOpen(client: DBClient, userId: string, isOpen: boolean): Promise<boolean> {
  const { data, error } = await client.from("viewer_queues").update({ is_open: isOpen }).eq("user_id", userId).neq("is_open", isOpen).select("user_id");
  if (error) throw error;
  if (data.length > 0 || !isOpen) return data.length > 0;
  const made = await client.from("viewer_queues").upsert({ user_id: userId, is_open: true }, { onConflict: "user_id", ignoreDuplicates: true }).select("user_id");
  if (made.error) throw made.error;
  return made.data.length > 0;
}

/** Somebody who waits. `place` 1 plays first. An account is there when they used it to join, or connected both. */
export type WaitingViewer = {
  id: string;
  twitch_user_id: string | null;
  discord_user_id: string | null;
  name: string;
  game_name: string | null;
  games_played: number;
  place: number;
};

/** Who waits, in the order they play. */
export async function listWaiting(client: DBClient, userId: string): Promise<WaitingViewer[]> {
  const { data, error } = await client.rpc("waiting_in_queue", { p_user_id: userId });
  if (error) throw error;
  return data;
}

/** Without a Twitch account they joined in Discord. */
export type Player = { name: string; game_name: string | null; twitch_user_id: string | null };

/** Who was taken in this round and is still there: with the queue's own round, who plays now. */
export async function listPlayers(client: DBClient, userId: string, round: number): Promise<(Player & { id: string; discord_user_id: string | null })[]> {
  const { data, error } = await client
    .from("viewer_queue_entries")
    .select("id, twitch_user_id, discord_user_id, name, game_name")
    .eq("user_id", userId)
    .eq("playing_round", round)
    .order("name")
    .order("id");
  if (error) throw error;
  return data;
}

/** What viewers type in Twitch chat to join, or null when that command is off there. */
async function getJoinCommand(client: DBClient, userId: string): Promise<string | null> {
  const { data, error } = await client
    .from("chat_commands")
    .select("names")
    .eq("user_id", userId)
    .eq("builtin", "join")
    .eq("enabled", true)
    .eq("on_twitch", true)
    .maybeSingle();
  if (error) throw error;
  return data?.names[0] ? `!${data.names[0]}` : null;
}

/** The queue for an overlay: names and numbers, nothing else about anybody. */
export async function getOverlayQueue(client: DBClient, userId: string): Promise<OverlayQueue> {
  const [queue, waiting, join] = await Promise.all([getViewerQueue(client, userId), listWaiting(client, userId), getJoinCommand(client, userId)]);
  const playing = queue.round === 0 ? [] : await listPlayers(client, userId, queue.round);
  return {
    open: queue.is_open,
    playing: playing.map(({ name }) => name),
    next: waiting.slice(0, OVERLAY_QUEUE_NEXT).map(({ name }) => name),
    waiting: waiting.length,
    join,
  };
}

// The rest needs the service role: the database lets nobody else change who is in it.

const OUTCOMES = ["joined", "already", "closed", "full", "needs_name"] as const;
/** `place` is there for "joined" and "already". */
export type JoinedQueue = { outcome: (typeof OUTCOMES)[number]; place: number | null };

/** The account somebody uses. With their other one connected they are the same person. */
export type QueueAccount = { twitchUserId: string } | { discordUserId: string };

/** `isSubscriber`: null when nobody knows. `guildId`: the server they are in. */
type JoiningViewer = { name: string; gameName: string | null; isSubscriber: boolean | null } & (
  | { twitchUserId: string }
  | { discordUserId: string; guildId: string }
);

export async function joinQueue(client: DBClient, userId: string, viewer: JoiningViewer): Promise<JoinedQueue> {
  const inDiscord = "discordUserId" in viewer;
  const { data, error } = await client
    .rpc("join_viewer_queue", {
      p_user_id: userId,
      // The generated type leaves out what can be empty.
      p_twitch_user_id: (inDiscord ? null : viewer.twitchUserId) as string,
      p_name: viewer.name,
      p_game_name: viewer.gameName as string,
      p_is_subscriber: viewer.isSubscriber as boolean,
      ...(inDiscord && { p_discord_user_id: viewer.discordUserId, p_guild_id: viewer.guildId }),
    })
    .single();
  if (error) throw error;
  const outcome = OUTCOMES.find((one) => one === data.outcome);
  if (!outcome) throw new Error(`join_viewer_queue gave "${data.outcome}"`);
  return { outcome, place: data.place };
}

/** Takes somebody out, also when they are playing. False when they weren't in it. `entryId`: of a WaitingViewer or a player. */
export async function leaveQueue(client: DBClient, userId: string, who: QueueAccount | { entryId: string }): Promise<boolean> {
  const { data, error } = await client.rpc("leave_viewer_queue", {
    p_user_id: userId,
    ...("entryId" in who ? { p_entry_id: who.entryId } : "discordUserId" in who ? { p_discord_user_id: who.discordUserId } : { p_twitch_user_id: who.twitchUserId }),
  });
  if (error) throw error;
  return data;
}

/** Puts somebody who waits first. False when they don't. */
export async function moveToTop(client: DBClient, userId: string, entryId: string): Promise<boolean> {
  const { data, error } = await client
    .from("viewer_queue_entries")
    .update({ moved_up_at: new Date().toISOString() })
    .eq("user_id", userId)
    .eq("id", entryId)
    .not("joined_at", "is", null)
    .select("id");
  if (error) throw error;
  return data.length > 0;
}

/**
 * Takes the next ones to play, and gives them. Nobody when nobody waits.
 * `count`: without it, how many the streamer set. `key`: the same one again
 * gives the same people. `afterRound`: only when that is still the round.
 */
export async function takeNext(client: DBClient, userId: string, { count, key, afterRound }: { count?: number; key?: string; afterRound?: number } = {}): Promise<Player[]> {
  const { data, error } = await client.rpc("take_next_in_queue", { p_user_id: userId, p_count: count, p_key: key, p_after_round: afterRound });
  if (error) throw error;
  return data;
}

/** Takes everybody out, and forgets who played. Gives how many there were. */
export async function emptyQueue(client: DBClient, userId: string): Promise<number> {
  const { error, count } = await client.from("viewer_queue_entries").delete({ count: "exact" }).eq("user_id", userId);
  if (error) throw error;
  return count ?? 0;
}

// For the engine --------------------------------------------------------------

/** A round chat has to hear about. */
export type QueueTurn = { userId: string; round: number };

/** Rounds of the last minutes that chat didn't hear about yet, of one account or of all. */
export async function listTurnsToTell(client: DBClient, since: Date, userId?: string): Promise<QueueTurn[]> {
  const recent = client.from("viewer_queues").select("user_id, round, announced_round").gte("round_at", since.toISOString()).limit(1000);
  const { data, error } = await (userId === undefined ? recent : recent.eq("user_id", userId));
  if (error) throw error;
  return data.filter((row) => row.announced_round < row.round).map((row) => ({ userId: row.user_id, round: row.round }));
}

export async function markTurnTold(client: DBClient, { userId, round }: QueueTurn): Promise<void> {
  const { error } = await client.from("viewer_queues").update({ announced_round: round }).eq("user_id", userId).lt("announced_round", round);
  if (error) throw error;
}

/** Closes and empties the queues of streams that are over. Gives whose they were. */
export async function closeLeftQueues(client: DBClient): Promise<string[]> {
  const { data, error } = await client.rpc("close_left_viewer_queues");
  if (error) throw error;
  return data;
}
