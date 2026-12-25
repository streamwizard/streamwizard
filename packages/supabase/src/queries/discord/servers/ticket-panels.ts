import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../../types/supabase";
import { isDuplicateRow } from "../../../lib/discord-posts";
import { clearProblems } from "./problems";

type DBClient = SupabaseClient<Database>;
type Panels = Database["public"]["Tables"]["discord_ticket_panels"];

export type DiscordTicketPanel = Panels["Row"];

// Ticket panels of streamers' servers: a server can have several, each with
// its own choice of ticket categories. `panel` holds @repo/discord-message's
// TicketPanel; parse it with parseTicketPanel. StreamWizard's own server keeps
// its one panel in discord_ticket_settings.
//
// category_ids can hold a category that was deleted since: only offer the ones
// that are in the server's own list (listTicketCategories).

export type TicketPanelInput = Pick<Panels["Insert"], "name" | "panel"> & {
  /** The categories this panel offers, 25 at most. */
  category_ids: string[];
};

/** In the order the streamer gave them. */
export async function listTicketPanels(client: DBClient, guildId: string): Promise<DiscordTicketPanel[]> {
  const { data, error } = await client
    .from("discord_ticket_panels")
    .select("*")
    .eq("guild_id", guildId)
    .order("position", { ascending: true })
    .order("created_at", { ascending: true })
    .order("id");
  if (error) throw error;
  return data;
}

export async function getTicketPanel(
  client: DBClient,
  guildId: string,
  id: string,
): Promise<DiscordTicketPanel | null> {
  const { data, error } = await client
    .from("discord_ticket_panels")
    .select("*")
    .eq("guild_id", guildId)
    .eq("id", id)
    .maybeSingle();
  if (error) throw error;
  return data;
}

/**
 * Whether a panel wasn't saved because the server has one with that name
 * already. Capitals and spaces around it don't count. Two at once can't both
 * get the name either.
 */
export function isPanelNameTaken(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && isDuplicateRow({ code: String(error.code) });
}

/** One too many for the plan throws (isDiscordLimitError), and so does a name that is taken (isPanelNameTaken). */
export async function createTicketPanel(
  client: DBClient,
  guildId: string,
  input: TicketPanelInput & { position?: number },
): Promise<DiscordTicketPanel> {
  const { data, error } = await client
    .from("discord_ticket_panels")
    .insert({ guild_id: guildId, ...input })
    .select()
    .single();
  if (error) throw error;
  return data;
}

/** Null when it is gone. A name that is taken throws (isPanelNameTaken). What is in Discord only changes when the bot publishes the panel. */
export async function updateTicketPanel(
  client: DBClient,
  guildId: string,
  id: string,
  patch: Partial<TicketPanelInput & { position: number }>,
): Promise<DiscordTicketPanel | null> {
  const { data, error } = await client
    .from("discord_ticket_panels")
    .update(patch)
    .eq("guild_id", guildId)
    .eq("id", id)
    .select()
    .maybeSingle();
  if (error) throw error;
  return data;
}

/** Let the bot take its message down first: without this row nobody knows where it is. */
export async function deleteTicketPanel(client: DBClient, guildId: string, id: string): Promise<void> {
  const { error } = await client.from("discord_ticket_panels").delete().eq("guild_id", guildId).eq("id", id);
  if (error) throw error;
  await clearProblems(client, { guildId, feature: "tickets", subjectId: id });
}

/** Where the bot put the panel, or null once it took it down. False when the panel is gone. */
export async function recordTicketPanelPost(
  client: DBClient,
  guildId: string,
  id: string,
  post: { channelId: string; messageIds: string[] } | null,
): Promise<boolean> {
  const { data, error } = await client
    .from("discord_ticket_panels")
    .update({ channel_id: post?.channelId ?? null, message_ids: post?.messageIds ?? [] })
    .eq("guild_id", guildId)
    .eq("id", id)
    .select("id");
  if (error) throw error;
  return data.length > 0;
}
