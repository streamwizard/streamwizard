import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../../types/supabase";
import type { DiscordServerFeature } from "./settings";

type DBClient = SupabaseClient<Database>;

export type DiscordServerProblem = Database["public"]["Tables"]["discord_server_problems"]["Row"];
/** The features with a switch, plus what has none. */
export type DiscordProblemFeature = DiscordServerFeature | "messages" | "commands";

/** What a streamer's server can't do right now, oldest first. The dashboard shows it. */
export async function listProblems(client: DBClient, guildId: string): Promise<DiscordServerProblem[]> {
  const { data, error } = await client
    .from("discord_server_problems")
    .select("*")
    .eq("guild_id", guildId)
    .order("first_seen_at", { ascending: true });

  if (error) throw error;
  return data;
}

export interface ProblemReport {
  guildId: string;
  feature: DiscordProblemFeature;
  /** Lower case letters and underscores, like "missing_permission". */
  code: string;
  /** The one target, rule or channel it is about. Left out: the whole feature. */
  subjectId?: string;
  /**
   * The streamer reads this sentence as it is: say what is wrong and what to
   * do. Always one of our own, never an answer from Discord or Twitch.
   */
  detail: string;
}

/** Adds a problem, or says that it is still there. */
export async function reportProblem(client: DBClient, { guildId, feature, code, subjectId, detail }: ProblemReport): Promise<void> {
  // Without first_seen_at, so an older problem keeps its date.
  const { error } = await client.from("discord_server_problems").upsert(
    {
      guild_id: guildId,
      feature,
      code,
      subject_id: subjectId ?? "",
      detail,
      last_seen_at: new Date().toISOString(),
    },
    { onConflict: "guild_id,feature,code,subject_id" },
  );
  if (error) throw error;
}

/**
 * Removes the problems of a feature: of one subject once it works again or is
 * deleted, or all of them when its switch goes off.
 */
export async function clearProblems(
  client: DBClient,
  { guildId, feature, subjectId, code }: Pick<ProblemReport, "guildId" | "feature" | "subjectId"> & { code?: string },
): Promise<void> {
  let query = client.from("discord_server_problems").delete().eq("guild_id", guildId).eq("feature", feature);
  if (subjectId !== undefined) query = query.eq("subject_id", subjectId);
  if (code !== undefined) query = query.eq("code", code);

  const { error } = await query;
  if (error) throw error;
}
