import type { Guild } from "discord.js";
import { parseBuiltMessage, type BuiltMessage } from "@repo/discord-message";
import { DEFAULT_BIRTHDAY } from "@repo/discord-message/birthday";
import type { DiscordServerSettings } from "@repo/supabase/queries/discord/servers/settings";
import type { MessageChannel } from "@/lib/channel-checks";
import { getServerAccess, mayStart } from "@/modules/servers/access";
import { neededFor } from "@/modules/welcome/greeting";
import { findPostPlace } from "@/modules/welcome/post-place";
import { problemsOver, showProblem, type Problem, type ProblemPlace } from "@/modules/welcome/problems";

export type BirthdaySettings = Pick<DiscordServerSettings, "birthday_channel_id" | "birthday_message">;
export type BirthdaySetup = { channel: MessageChannel } | { problem: Problem; missing?: string[] };

/** What can be wrong with the morning post. The role has problems of its own, which rest-api keeps up. */
const PROBLEMS = ["no_birthday_channel", "channel_gone", "missing_permission", "message_refused", "birthday_not_sent"] as const satisfies readonly Problem[];

const placeOf = (guildId: string): ProblemPlace => ({ guildId, feature: "birthdays" });

/** Shows this one and takes the others away. Null: nothing is wrong. */
export async function setBirthdayProblem(guildId: string, problem: Problem | null, missing?: string[]): Promise<void> {
  if (problem) await showProblem(placeOf(guildId), problem, missing);
  await problemsOver(placeOf(guildId), PROBLEMS, problem);
}

/** The message as the streamer saved it, or ours. */
export const birthdayMessage = ({ birthday_message: saved }: BirthdaySettings): BuiltMessage => (saved && parseBuiltMessage(saved)) || DEFAULT_BIRTHDAY;

/** The channel when this can be posted in it right now. Throws when Discord doesn't say. */
export async function findBirthdayChannel(guild: Guild, { birthday_channel_id: channelId }: BirthdaySettings, message: BuiltMessage): Promise<BirthdaySetup> {
  if (!channelId) return { problem: "no_birthday_channel" };
  return findPostPlace(guild, channelId, neededFor(message));
}

/** For the dashboard: says what is in the way before it is somebody's birthday. */
export async function checkBirthdays(guild: Guild): Promise<void> {
  const access = await getServerAccess(guild.id);
  if (access.kind !== "active" || !mayStart(access, "birthdays")) return;
  const { settings } = access.server;
  const setup = await findBirthdayChannel(guild, settings, birthdayMessage(settings));
  if ("problem" in setup) await setBirthdayProblem(guild.id, setup.problem, setup.missing);
  // That Discord takes the message only shows when one is sent.
  else await problemsOver(placeOf(guild.id), PROBLEMS.slice(0, 3));
}
