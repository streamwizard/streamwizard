import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../../types/supabase";
import { fetchAllPages } from "../../../lib/fetch-all-pages";
import { readByIds } from "../../../lib/read-by-ids";

type DBClient = SupabaseClient<Database>;
type Tables = Database["public"]["Tables"];

// Birthdays in streamers' servers: what members fill in about themselves, and
// the morning post the bot makes of it. Never a year: we don't know how old
// anybody is. They go when somebody leaves (deleteMemberActivity() and
// forgetDepartedMembers() delete them too).

/** A day of the year, 29 February too. */
export interface BirthdayDate {
  month: number;
  day: number;
}
export type DiscordBirthday = Pick<Tables["discord_birthdays"]["Row"], "discord_user_id" | "month" | "day" | "listed" | "celebrated_year">;

const COLUMNS = "discord_user_id, month, day, listed, celebrated_year";

/** What somebody filled in for this server, or null. */
export async function getBirthday(client: DBClient, guildId: string, discordUserId: string): Promise<DiscordBirthday | null> {
  const { data, error } = await client.from("discord_birthdays").select(COLUMNS).eq("guild_id", guildId).eq("discord_user_id", discordUserId).maybeSingle();
  if (error) throw error;
  return data;
}

/** `listed`: they were told that others can ask for the next birthdays. Another date keeps what was celebrated already. */
export async function saveBirthday(client: DBClient, guildId: string, discordUserId: string, { month, day, listed }: BirthdayDate & { listed: boolean }): Promise<void> {
  const { error } = await client
    .from("discord_birthdays")
    .upsert({ guild_id: guildId, discord_user_id: discordUserId, month, day, listed }, { onConflict: "guild_id,discord_user_id" });
  if (error) throw error;
}

/** Whether there was one. */
export async function deleteBirthday(client: DBClient, guildId: string, discordUserId: string): Promise<boolean> {
  const { data, error } = await client.from("discord_birthdays").delete().eq("guild_id", guildId).eq("discord_user_id", discordUserId).select("discord_user_id");
  if (error) throw error;
  return data.length > 0;
}

/** How many members of the server filled theirs in. */
export async function countBirthdays(client: DBClient, guildId: string): Promise<number> {
  const { count, error } = await client.from("discord_birthdays").select("discord_user_id", { count: "exact", head: true }).eq("guild_id", guildId);
  if (error) throw error;
  return count ?? 0;
}

/** The first birthdays from this day on, over the end of the year. Only of people who know that others can see them. */
export async function listNextBirthdays(client: DBClient, guildId: string, { month, day }: BirthdayDate, limit: number): Promise<DiscordBirthday[]> {
  const read = async (range: string, most: number): Promise<DiscordBirthday[]> => {
    const { data, error } = await client
      .from("discord_birthdays")
      .select(COLUMNS)
      .eq("guild_id", guildId)
      .eq("listed", true)
      .or(range)
      .order("month")
      .order("day")
      .order("discord_user_id")
      .limit(most);
    if (error) throw error;
    return data;
  };
  const thisYear = await read(`month.gt.${month},and(month.eq.${month},day.gte.${day})`, limit);
  if (thisYear.length === limit) return thisYear;
  return [...thisYear, ...(await read(`month.lt.${month},and(month.eq.${month},day.lt.${day})`, limit - thisYear.length))];
}

// ---------------------------------------------------------------------------
// The morning post, for the bot
// ---------------------------------------------------------------------------

type PostRow = Tables["discord_birthday_posts"]["Row"];
/** `birthdays`: whose birthday it is. `server_birthdays`: who joined this many years ago today. */
export type BirthdayPostKind = "birthdays" | "server_birthdays";
/** A post to make now. `day` is the date it is in the server, like 2027-05-03. */
export type ClaimedBirthdayPost = PostRow & { kind: BirthdayPostKind; claimed_at: string; first_tried_at: string };

/** Somebody can fill it in on the day itself. They get a post too, together with who else did by then. */
const NEXT_POST_AFTER_MS = 10 * 60_000;
/** Then it is enough for a day, also for somebody who keeps changing theirs. */
export const BIRTHDAY_POSTS_PER_DAY = 5;
/** After this without an answer from Discord it counts as posted: a second one is worse than none. */
const GIVE_UP_AFTER_MS = 3 * 60_000;

/**
 * Takes the posts that are due. Finish each with finishBirthdayPost(), or give
 * it back with retryBirthdayPost(). One that isn't comes back after a minute.
 */
export async function claimBirthdayPosts(client: DBClient, limit = 20): Promise<ClaimedBirthdayPost[]> {
  const { data, error } = await client
    .rpc("claim_discord_birthday_posts", { p_limit: limit })
    // The function fills both moments, and the table's check holds the kinds.
    .overrideTypes<ClaimedBirthdayPost[], { merge: false }>();
  if (error) throw error;
  return data;
}

/** Whether a post that may have got through can still be sent again: for a few minutes Discord gives back the one it has. */
export const mayRetryBirthdayPost = ({ first_tried_at }: Pick<ClaimedBirthdayPost, "first_tried_at">, now = new Date()): boolean =>
  now.getTime() - Date.parse(first_tried_at) < GIVE_UP_AFTER_MS;

/** Whose birthday it is that day and wasn't celebrated yet that year, who filled it in first on top. */
export async function listDueBirthdays(client: DBClient, guildId: string, day: string): Promise<string[]> {
  return fetchAllPages((from, to) => client.rpc("due_discord_birthdays", { p_guild_id: guildId, p_day: day }).range(from, to));
}

async function endPost(client: DBClient, { guild_id, kind, claimed_at }: ClaimedBirthdayPost, values: Tables["discord_birthday_posts"]["Update"]): Promise<void> {
  const { error } = await client.from("discord_birthday_posts").update({ claimed_at: null, ...values }).eq("guild_id", guild_id).eq("kind", kind).eq("claimed_at", claimed_at);
  if (error) throw error;
}

/** Celebrated: not again this year, whatever date they fill in next. */
export async function markCelebrated(client: DBClient, guildId: string, discordUserIds: string[], day: string): Promise<void> {
  await readByIds(discordUserIds, (ids) =>
    client
      .from("discord_birthdays")
      .update({ celebrated_year: Number(day.slice(0, 4)) })
      .eq("guild_id", guildId)
      .in("discord_user_id", ids)
      .select("discord_user_id"),
  );
}

/** This one is done. Call markCelebrated() first. `posted`: something is in Discord now. */
export async function finishBirthdayPost(client: DBClient, post: ClaimedBirthdayPost, { posted }: { posted: boolean }, now = new Date()): Promise<void> {
  const posts = post.posts + (posted ? 1 : 0);
  const another = post.kind === "birthdays" && posts < BIRTHDAY_POSTS_PER_DAY;
  await endPost(client, post, { posts, first_tried_at: null, next_try_at: another ? new Date(now.getTime() + (posted ? NEXT_POST_AFTER_MS : 0)).toISOString() : null });
}

/** Gives it back, for later today. `nothingSent`: Discord surely has nothing of it, so the next try starts over. */
export async function retryBirthdayPost(client: DBClient, post: ClaimedBirthdayPost, at: Date, { nothingSent }: { nothingSent: boolean }): Promise<void> {
  await endPost(client, post, { next_try_at: at.toISOString(), ...(nothingSent ? { first_tried_at: null } : {}) });
}
