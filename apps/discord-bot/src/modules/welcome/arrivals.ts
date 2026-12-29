import type { Guild, GuildMember, PartialGuildMember } from "discord.js";
import { reportError } from "@repo/sentry";
import { wasWaiting } from "@/modules/members/rules-screen";
import { postAboutMember } from "./greeting";
import { giveJoinRole, type JoinRoleSettings } from "./join-role";
import { checkPost, findPostSetup, postInTurn, setPostProblem, welcomePost, type WelcomeSettings } from "./member-post";

// New members of a streamer's server: the join role and the welcome message.
// StreamWizard's own server has its own welcome (lib/welcome.ts).
//
// Somebody who still has to accept the server's rules can't do anything in it
// yet, and a role would let them skip that. Both wait until they are through,
// so somebody who never accepts gets neither.

/** For the dashboard: says what keeps the welcome from working before somebody joins. */
export const checkWelcome = (guild: Guild, settings: WelcomeSettings): Promise<void> => checkPost(guild, welcomePost(settings));

async function welcome(member: GuildMember, settings: WelcomeSettings): Promise<void> {
  const { guild } = member;
  // Gone again while others were welcomed.
  if (!guild.members.cache.has(member.id)) return;
  const post = welcomePost(settings);
  const setup = await findPostSetup(guild, post);
  if ("problem" in setup) return setPostProblem(guild.id, "welcome", setup.problem, setup.missing);
  await setPostProblem(guild.id, "welcome", await postAboutMember(setup.channel, member, setup.message, post));
}

async function receive(member: GuildMember, settings: WelcomeSettings & JoinRoleSettings): Promise<void> {
  await giveJoinRole(member, settings).catch((error: unknown) =>
    reportError(error, "discord-bot welcome: join role", { guildId: member.guild.id }),
  );
  if (settings.welcome_enabled) await postInTurn(member.guild.id, "welcome", () => welcome(member, settings));
}

/** Somebody joined a streamer's server. Never throws. */
export async function memberJoined(member: GuildMember, settings: WelcomeSettings & JoinRoleSettings): Promise<void> {
  if (member.user.bot || member.pending) return;
  await receive(member, settings);
}

/**
 * Whether this change of a member is them getting through the server's rules.
 * Of a member the bot didn't come across since it started, only the member list
 * knows whether they were waiting. When that doesn't say so either, the answer
 * is no: anything could have changed.
 */
export function gotThroughRules(before: Pick<GuildMember | PartialGuildMember, "pending">, after: GuildMember): boolean {
  // Asked every time, which takes them off that list: an outage empties what discord.js remembers, and they would get through twice.
  const waitedOnList = wasWaiting(after.guild, after.id);
  return (before.pending ?? waitedOnList) && !after.pending && !after.user.bot;
}

/** Somebody is through the rules of a streamer's server. Never throws. */
export const memberThroughRules = (member: GuildMember, settings: WelcomeSettings & JoinRoleSettings): Promise<void> =>
  receive(member, settings);
