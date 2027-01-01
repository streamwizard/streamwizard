import type { Guild, GuildMember } from "discord.js";
import { discordNonce } from "@repo/discord-api/nonce";
import { type BirthdayFacts, birthdayMentions, resolveBirthday } from "@repo/discord-message/birthday";
import { supabase } from "@repo/supabase";
import {
  type ClaimedBirthdayPost,
  deleteBirthday,
  finishBirthdayPost,
  listDueBirthdays,
  markCelebrated,
  mayRetryBirthdayPost,
  retryBirthdayPost,
} from "@repo/supabase/queries/discord/servers/birthdays";
import { requestBirthdayRoles } from "@repo/supabase/queries/discord/servers/role-grants";
import type { DiscordServerSettings } from "@repo/supabase/queries/discord/servers/settings";
import { somebodyHasBirthday } from "@/modules/workflows/birthdays";
import { findPresent } from "./celebrants";
import { readDate } from "./dates";
import { type BirthdayPost, postBirthday, type PostResult } from "./post";
import { reportBirthdayError } from "./report";
import { findServerYears, serverYearsMessage } from "./server-years";
import { birthdayMessage, findBirthdayChannel, setBirthdayProblem } from "./setup";

// One morning post of a server, claimed in the database by the caller. What
// comes of it is written in its row before this returns; when it throws, the
// claim runs out after a minute and it is tried again.

/** After something that has to be put right first. It goes on until the day is over in that server. */
const LATER_MS = 10 * 60_000;
/** The wait between two rounds, so also until a post without an answer is tried again. */
export const ROUND_MS = 20_000;

export interface BirthdayServer {
  guild: Guild;
  /** The account the server belongs to. */
  userId: string;
  settings: DiscordServerSettings;
}

/** What to post, and what goes with it once it is up. Null: nothing to say today. */
type Prepared = (BirthdayPost & { posted?: () => Promise<void> }) | null;

/** Whether this is the first time somebody works on it, so nothing of it can be in Discord. */
const isFirstTry = ({ first_tried_at, claimed_at }: ClaimedBirthdayPost): boolean => Date.parse(first_tried_at) === Date.parse(claimed_at);

const later = (post: ClaimedBirthdayPost, ms: number, nothingSent = isFirstTry(post)): Promise<void> =>
  retryBirthdayPost(supabase, post, new Date(Date.now() + ms), { nothingSent });

/** Members with these names, for {birthdays}. */
export const factsOf = (guild: Guild, members: readonly GuildMember[]): BirthdayFacts => ({
  people: members.map(({ id, displayName }) => ({ id, name: displayName })),
  serverName: guild.name,
});

async function prepareBirthdays(post: ClaimedBirthdayPost, { guild, settings }: BirthdayServer): Promise<Prepared> {
  const { here, gone } = await findPresent(guild, await listDueBirthdays(supabase, guild.id, post.day));
  // They left while the bot was away.
  for (const id of gone) await deleteBirthday(supabase, guild.id, id);
  if (here.length === 0) return null;

  const facts = factsOf(guild, here);
  const { line, ids } = birthdayMentions(facts);
  return {
    message: resolveBirthday(birthdayMessage(settings), facts),
    named: { line, ping: settings.birthday_ping ? ids : [] },
    nonceOf: (index) => discordNonce("birthdays", guild.id, post.day, String(post.posts), String(index)),
    posted: () => celebrated(post, { guild, settings }, here),
  };
}

/** First that it was celebrated: without the rest it is still their day, and twice is worse. */
async function celebrated({ day }: ClaimedBirthdayPost, { guild, settings }: Pick<BirthdayServer, "guild" | "settings">, members: GuildMember[]): Promise<void> {
  const discordUserIds = members.map(({ id }) => id);
  const { year } = readDate(day);
  await markCelebrated(supabase, guild.id, discordUserIds, day);
  if (settings.birthday_role_id) await requestBirthdayRoles(supabase, { guildId: guild.id, discordUserIds, roleId: settings.birthday_role_id, year });
  for (const member of members) somebodyHasBirthday(member, year);
}

async function prepareServerYears({ day }: ClaimedBirthdayPost, { guild, settings }: BirthdayServer): Promise<Prepared> {
  const found = await findServerYears(guild, day, settings.birthday_time_zone);
  if (found.length === 0) return null;
  return { message: serverYearsMessage(found), named: { line: "", ping: [] }, nonceOf: (index) => discordNonce("server-birthdays", guild.id, day, String(index)) };
}

/** `server` is null when the bot can't post in it right now: Discord has an outage there, or it is being added. */
export async function celebrate(post: ClaimedBirthdayPost, server: BirthdayServer | null): Promise<void> {
  if (!server) return later(post, ROUND_MS);
  const prepared = await (post.kind === "birthdays" ? prepareBirthdays(post, server) : prepareServerYears(post, server));
  if (!prepared) return finishBirthdayPost(supabase, post, { posted: false });

  // Somebody was sending it and never said how that went.
  if (!mayRetryBirthdayPost(post)) return settle(post, prepared, server.guild.id, "birthday_not_sent");

  const setup = await findBirthdayChannel(server.guild, server.settings, prepared.message);
  if ("problem" in setup) {
    await setBirthdayProblem(server.guild.id, setup.problem, setup.missing);
    return later(post, LATER_MS);
  }
  await handleResult(post, prepared, server.guild.id, await postBirthday(setup.channel, server, prepared));
}

async function handleResult(post: ClaimedBirthdayPost, prepared: NonNullable<Prepared>, guildId: string, result: PostResult): Promise<void> {
  if (result.is === "posted") return settle(post, prepared, guildId, null);
  if (result.is === "refused") {
    await setBirthdayProblem(guildId, result.problem);
    return later(post, LATER_MS, true);
  }
  reportBirthdayError(result.cause, guildId);
  if (mayRetryBirthdayPost(post, new Date(Date.now() + ROUND_MS))) return later(post, 0, false);
  await settle(post, prepared, guildId, "birthday_not_sent");
}

/** It is up, or it may be: then a second one is worse than none. */
async function settle(post: ClaimedBirthdayPost, { posted }: NonNullable<Prepared>, guildId: string, problem: "birthday_not_sent" | null): Promise<void> {
  await posted?.();
  await finishBirthdayPost(supabase, post, { posted: true });
  await setBirthdayProblem(guildId, problem);
}
