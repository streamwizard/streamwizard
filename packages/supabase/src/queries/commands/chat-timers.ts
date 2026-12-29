import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAllPages } from "../../lib/fetch-all-pages";
import type { Database } from "../../types/supabase";

type DBClient = SupabaseClient<Database>;
type Row = Database["public"]["Tables"]["chat_timers"]["Row"];

const COLUMNS = "id, name, messages, every_minutes, min_chat_messages, highlight, enabled, enabled_at, last_posted_at, posts, messages_missing, problem";

/** What the streamer sets. */
export type ChatTimerValues = Pick<Row, "name" | "messages" | "every_minutes" | "min_chat_messages" | "highlight" | "enabled">;
/** With what the engine keeps: `posts` says whose turn it is, `messages_missing` that it waits for chat, `problem` why its last message didn't get there. */
export type ChatTimer = ChatTimerValues & Pick<Row, "id" | "enabled_at" | "last_posted_at" | "posts" | "messages_missing" | "problem">;

/** Oldest first, so a row stays where it is when it's changed. */
export async function listChatTimers(client: DBClient, userId: string): Promise<ChatTimer[]> {
  const { data, error } = await client.from("chat_timers").select(COLUMNS).eq("user_id", userId).order("created_at").order("id");
  if (error) throw error;
  return data;
}

export type SavedTimer = "saved" | "full" | "taken" | "missing";

/** Adds one, or changes the one with this id. "taken": there is one with this name. */
export async function saveChatTimer(client: DBClient, userId: string, id: string | null, values: ChatTimerValues): Promise<SavedTimer> {
  const { data, error } = await (id === null
    ? client.from("chat_timers").insert({ ...values, user_id: userId }).select("id")
    : client.from("chat_timers").update(values).eq("user_id", userId).eq("id", id).select("id"));
  if (error?.code === "23505") return "taken";
  if (error?.code === "23514" && error.message.includes("limit")) return "full";
  if (error) throw error;
  return data.length > 0 ? "saved" : "missing";
}

/** Switches one on or off, by its id or by its name in any capitals. Its name, or null when it isn't there. */
export async function switchChatTimer(client: DBClient, userId: string, which: { id: string } | { name: string }, enabled: boolean): Promise<string | null> {
  const mine = client.from("chat_timers").update({ enabled }).eq("user_id", userId);
  const { data, error } = await ("id" in which ? mine.eq("id", which.id) : mine.ilike("name", which.name.replace(/[%_\\]/g, "\\$&"))).select("name");
  if (error) throw error;
  return data[0]?.name ?? null;
}

/** False when it wasn't there. */
export async function deleteChatTimer(client: DBClient, userId: string, id: string): Promise<boolean> {
  const { data, error } = await client.from("chat_timers").delete().eq("user_id", userId).eq("id", id).select("id");
  if (error) throw error;
  return data.length > 0;
}

// For the engine -------------------------------------------------------------

/** One that is on, of a channel that is live. */
export type RunningTimer = Pick<Row, "id" | "user_id" | "every_minutes" | "min_chat_messages" | "enabled_at" | "last_posted_at" | "posts" | "messages_missing"> & {
  broadcaster_id: string;
  stream_started_at: string | null;
};

/** Every timer that is on, of all channels that are live now. */
export async function listRunningTimers(client: DBClient): Promise<RunningTimer[]> {
  // The generated type leaves out that a column can be empty.
  return fetchAllPages<RunningTimer>((from, to) => client.rpc("running_chat_timers").order("id").range(from, to));
}

/**
 * Takes a timer's turn before its message goes out, so it can never go out
 * twice: null when it was switched off, removed or posted since. The same
 * `at` again (a retry) gives the same turn. `posts` in the result counts this one.
 */
export async function claimTimerPost(client: DBClient, turn: { id: string; posts: number; at: string }): Promise<(ChatTimer & { user_id: string }) | null> {
  const claimed = await client
    .from("chat_timers")
    .update({ posts: turn.posts + 1, last_posted_at: turn.at, messages_missing: null })
    .eq("id", turn.id)
    .eq("posts", turn.posts)
    .eq("enabled", true)
    .select(`user_id, ${COLUMNS}`)
    .maybeSingle();
  if (claimed.error) throw claimed.error;
  if (claimed.data) return claimed.data;
  const again = await client
    .from("chat_timers")
    .select(`user_id, ${COLUMNS}`)
    .eq("id", turn.id)
    .eq("posts", turn.posts + 1)
    .eq("last_posted_at", turn.at)
    .eq("enabled", true)
    .maybeSingle();
  if (again.error) throw again.error;
  return again.data;
}

/** Keeps what the Timers tab says about one: what it waits for, or what went wrong. */
export async function noteOnTimer(client: DBClient, id: string, note: Partial<Pick<Row, "messages_missing" | "problem">>): Promise<void> {
  const { error } = await client.from("chat_timers").update(note).eq("id", id);
  if (error) throw error;
}
