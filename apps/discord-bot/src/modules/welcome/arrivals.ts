import type { Guild, GuildMember, PartialGuildMember } from "discord.js";
import { parseBuiltMessage, type BuiltMessage } from "@repo/discord-message";
import { reportError } from "@repo/sentry";
import type { DiscordServerSettings } from "@repo/supabase/queries/discord/servers/settings";
import type { MessageChannel } from "@/lib/channel-checks";
import { wasWaiting } from "@/modules/members/rules-screen";
import { neededFor, postWelcome } from "./greeting";
import { giveJoinRole, type JoinRoleSettings } from "./join-role";
import { findPostPlace } from "./post-place";
import { POST_PROBLEMS, problemsOver, showProblem, type Problem } from "./problems";

// New members of a streamer's server: the join role and the welcome message.
// StreamWizard's own server has its own welcome (lib/welcome.ts).
//
// Somebody who still has to accept the server's rules can't do anything in it
// yet, and a role would let them skip that. Both wait until they are through,
// so somebody who never accepts gets neither.

export type WelcomeSettings = Pick<DiscordServerSettings, "welcome_enabled" | "welcome_channel_id" | "welcome_message">;

/** Discord takes about one message a second in a channel. In a rush, whoever comes after this many isn't welcomed. */
const MAX_WAITING = 20;

/** Per server, the welcomes that still have to go out, one after the other. */
const lines = new Map<string, { last: Promise<void>; waiting: number }>();

export type WelcomeSetup =
  | { channel: MessageChannel; message: BuiltMessage }
  | { problem: Problem; missing?: string[] };

/** The saved welcome message and its channel, when both can be used right now. Throws when Discord doesn't say. */
export async function findWelcomeSetup(guild: Guild, settings: WelcomeSettings): Promise<WelcomeSetup> {
  const message = parseBuiltMessage(settings.welcome_message);
  if (!message || message.elements.length === 0) return { problem: "no_message" };
  // Those are for StreamWizard's own server, as in modules/messages.
  if (
    message.elements.some(
      (element) => element.type === "buttons" && element.buttons.some((button) => button.kind === "action"),
    )
  ) {
    return { problem: "message_refused" };
  }
  if (!settings.welcome_channel_id) return { problem: "no_channel" };
  const place = await findPostPlace(guild, settings.welcome_channel_id, neededFor(message));
  return "channel" in place ? { channel: place.channel, message } : place;
}

async function setProblem(guildId: string, problem: Problem | null, missing?: string[]): Promise<void> {
  const place = { guildId, feature: "welcome" } as const;
  if (problem) await showProblem(place, problem, missing);
  await problemsOver(place, POST_PROBLEMS, problem);
}

/** For the dashboard: says what keeps the welcome from working before somebody joins. */
export async function checkWelcome(guild: Guild, settings: WelcomeSettings): Promise<void> {
  if (!settings.welcome_enabled) return;
  const setup = await findWelcomeSetup(guild, settings);
  // That Discord takes the message only shows when one is sent.
  if ("problem" in setup) await setProblem(guild.id, setup.problem, setup.missing);
  else await problemsOver({ guildId: guild.id, feature: "welcome" }, POST_PROBLEMS, "message_refused");
}

async function welcome(member: GuildMember, settings: WelcomeSettings): Promise<void> {
  // Gone again while others were welcomed.
  if (!member.guild.members.cache.has(member.id)) return;
  const setup = await findWelcomeSetup(member.guild, settings);
  if ("problem" in setup) return setProblem(member.guild.id, setup.problem, setup.missing);
  await setProblem(member.guild.id, await postWelcome(setup.channel, member, setup.message));
}

function queueWelcome(member: GuildMember, settings: WelcomeSettings): Promise<void> {
  const guildId = member.guild.id;
  const line = lines.get(guildId) ?? { last: Promise.resolve(), waiting: 0 };
  if (line.waiting >= MAX_WAITING) return Promise.resolve();
  line.waiting++;
  lines.set(guildId, line);
  line.last = line.last
    .then(() => welcome(member, settings))
    .catch((error: unknown) => reportError(error, "discord-bot welcome: post", { guildId }))
    .finally(() => {
      line.waiting--;
      if (line.waiting === 0) lines.delete(guildId);
    });
  return line.last;
}

async function receive(member: GuildMember, settings: WelcomeSettings & JoinRoleSettings): Promise<void> {
  await giveJoinRole(member, settings).catch((error: unknown) =>
    reportError(error, "discord-bot welcome: join role", { guildId: member.guild.id }),
  );
  if (settings.welcome_enabled) await queueWelcome(member, settings);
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
