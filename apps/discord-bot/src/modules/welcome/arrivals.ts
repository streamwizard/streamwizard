import type { Guild, GuildMember, PartialGuildMember } from "discord.js";
import { reportError } from "@repo/sentry";
import { withText } from "@repo/discord-message/welcome";
import { finishBeforeStop, linkTextOf } from "@/modules/invites/link-extras";
import { giveLinkRole } from "@/modules/invites/link-role";
import { wasWaiting } from "@/modules/members/rules-screen";
import { postAboutMember } from "./greeting";
import { giveJoinRole, rulesToAgreeTo, type JoinRoleSettings } from "./join-role";
import { checkPost, findPostSetup, postInTurn, setPostProblem, welcomePost, type WelcomeSettings } from "./member-post";

// New members of a streamer's server: the join role, the role of the invite
// link they used and the welcome message, which can have a text for that link.
// StreamWizard's own server has its own welcome (lib/welcome.ts).
//
// Somebody who still has to accept the server's rules can't do anything in it
// yet, and a role would let them skip that. All of it waits until they are through,
// so somebody who never accepts gets nothing.

/** For the dashboard: says what keeps the welcome from working before somebody joins. */
export const checkWelcome = (guild: Guild, settings: WelcomeSettings): Promise<void> => checkPost(guild, welcomePost(settings));

/** `linkText`: takes the place of the texts the streamer wrote for everybody. */
async function welcome(member: GuildMember, settings: WelcomeSettings, linkText: string | null): Promise<void> {
  const { guild } = member;
  // Gone again while others were welcomed.
  if (!guild.members.cache.has(member.id)) return;
  const post = welcomePost(settings);
  const setup = await findPostSetup(guild, post);
  if ("problem" in setup) return setPostProblem(guild.id, "welcome", setup.problem, setup.missing);
  const { message, texts } = linkText === null ? { message: setup.message, texts: post.texts } : { message: withText(setup.message, linkText), texts: [] };
  await setPostProblem(guild.id, "welcome", await postAboutMember(setup.channel, member, message, { ...post, texts }));
}

async function receive(member: GuildMember, settings: WelcomeSettings & JoinRoleSettings): Promise<void> {
  // Before their turn, so nobody else waits for it.
  const linkText = settings.welcome_enabled ? linkTextOf(member) : null;
  // Like the join role: with a button under the rules it comes after that (agree.ts).
  if (!settings.join_role_enabled || !rulesToAgreeTo(settings)) giveLinkRole(member, settings.live_role_id);
  await giveJoinRole(member, settings).catch((error: unknown) =>
    reportError(error, "discord-bot welcome: join role", { guildId: member.guild.id }),
  );
  if (!linkText) return;
  const text = await linkText;
  await postInTurn(member.guild.id, "welcome", () => welcome(member, settings, text));
}

/** Somebody joined a streamer's server. Never throws. */
export async function memberJoined(member: GuildMember, settings: WelcomeSettings & JoinRoleSettings): Promise<void> {
  if (member.user.bot || member.pending) return;
  await finishBeforeStop(receive(member, settings));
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
  finishBeforeStop(receive(member, settings));
