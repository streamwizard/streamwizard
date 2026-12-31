import { cutText } from "../lib/text";
import { memberRef, named } from "./discord-refs";
import { POLL_TEXT_MAX, type DiscordInvite, type DiscordMember, type DiscordRef } from "./discord-types";
import { COMMAND_TEXT_MAX, type UserRef } from "./envelope";
import type { NeutralEventOf } from "./types";

/**
 * What the bot hands in for a streamer's Discord server. The ids are fixed by
 * what happened, so the same thing handed in twice (two bots during a deploy,
 * Discord sending it again) starts one run.
 *
 * Never hand in what a bot did, ours included, or a role change we made
 * ourselves (discord_role_marks): that is how a workflow would start itself. A
 * poll of a bot that ended is fine: it takes an hour, and people voted in it.
 */

type Happened = {
  /** The streamer's own Twitch channel. */
  broadcasterId: string;
  server: DiscordRef;
  member: DiscordMember;
  /** When it happened. */
  at: Date;
};

function head({ broadcasterId, at }: Pick<Happened, "broadcasterId" | "at">, ...id: string[]) {
  return { provider: "discord" as const, id: id.join("-"), broadcasterId, occurredAt: at.toISOString() };
}

export function commandUsed(e: Happened & { interactionId: string; channel: DiscordRef; command: string; text: string }): NeutralEventOf<"discord.command_used"> {
  return {
    ...head(e, e.interactionId),
    type: "discord.command_used",
    data: { server: named(e.server), member: memberRef(e.member), channel: named(e.channel), command: e.command, text: cutText(e.text.trim(), COMMAND_TEXT_MAX) },
  };
}

export function buttonClicked(e: Happened & { interactionId: string; channel: DiscordRef; messageId: string; button: string }): NeutralEventOf<"discord.button_clicked"> {
  return {
    ...head(e, e.interactionId),
    type: "discord.button_clicked",
    data: { server: named(e.server), member: memberRef(e.member), channel: named(e.channel), messageId: e.messageId, button: e.button },
  };
}

/** `at` is Discord's own moment of joining, so somebody who leaves and comes back counts again. */
export function memberJoined(e: Happened & { invite?: DiscordInvite | null }): NeutralEventOf<"discord.member_joined"> {
  return {
    ...head(e, "joined", e.server.id, e.member.id, String(e.at.getTime())),
    type: "discord.member_joined",
    data: { server: named(e.server), member: memberRef(e.member), ...(e.invite && { invite: e.invite }) },
  };
}

/** One a minute per member: Discord doesn't say when they left, and two bots hear it a moment apart. */
export function memberLeft(e: Happened): NeutralEventOf<"discord.member_left"> {
  return {
    ...head(e, "left", e.server.id, e.member.id, String(Math.floor(e.at.getTime() / 60_000))),
    type: "discord.member_left",
    data: { server: named(e.server), member: memberRef(e.member) },
  };
}

/**
 * `joinedAt` gives it one id for each time they are in the server, wherever they agree.
 * That id is known as long as the run is in the history: agreeing after that starts a new run.
 */
export function rulesAgreed({ joinedAt, ...e }: Happened & { joinedAt: Date | null }): NeutralEventOf<"discord.rules_agreed"> {
  return {
    ...head(e, "rules", e.server.id, e.member.id, String(joinedAt?.getTime() ?? 0)),
    type: "discord.rules_agreed",
    data: { server: named(e.server), member: memberRef(e.member) },
  };
}

/** `at` is Discord's own moment of the boost, so one boost is one event, however often Discord sends the member. */
export function serverBoosted(e: Happened): NeutralEventOf<"discord.server_boosted"> {
  return {
    ...head(e, "boosted", e.server.id, e.member.id, String(e.at.getTime())),
    type: "discord.server_boosted",
    data: { server: named(e.server), member: memberRef(e.member) },
  };
}

/**
 * One event a minute per member, role and direction, however often it changes.
 * That is also the last stop for two workflows that undo each other's roles,
 * should one of our own changes ever get here.
 */
export function roleChanged(e: Happened & { role: DiscordRef; change: "gained" | "lost" }): NeutralEventOf<"discord.role_gained"> | NeutralEventOf<"discord.role_lost"> {
  const minute = Math.floor(e.at.getTime() / 60_000);
  const rest = {
    ...head(e, `role-${e.change}`, e.server.id, e.member.id, e.role.id, String(minute)),
    data: { server: named(e.server), member: memberRef(e.member), role: named(e.role) },
  };
  return e.change === "gained" ? { ...rest, type: "discord.role_gained" } : { ...rest, type: "discord.role_lost" };
}

/** One a minute per member, channel and direction, like a role: Discord doesn't say when it happened, and two bots hear it a moment apart. */
export function voiceChanged(e: Happened & { voice: DiscordRef; change: "joined" | "left" }): NeutralEventOf<"discord.voice_joined"> | NeutralEventOf<"discord.voice_left"> {
  const minute = Math.floor(e.at.getTime() / 60_000);
  const rest = {
    ...head(e, `voice-${e.change}`, e.server.id, e.member.id, e.voice.id, String(minute)),
    data: { server: named(e.server), member: memberRef(e.member), voice: named(e.voice) },
  };
  return e.change === "joined" ? { ...rest, type: "discord.voice_joined" } : { ...rest, type: "discord.voice_left" };
}

/** `at` is when the link was made (`linked_at`). One for each of the streamer's servers the person is in. */
export function accountLinked(e: Happened & { user: UserRef }): NeutralEventOf<"discord.account_linked"> {
  return {
    ...head(e, "linked", e.server.id, e.member.id, e.user.id, String(e.at.getTime())),
    type: "discord.account_linked",
    data: { server: named(e.server), member: memberRef(e.member), user: e.user },
  };
}

/** How far back the bot looks for polls that ended while it was away. The engine takes them for as long. */
export const POLL_LOOK_BACK_MS = 12 * 60 * 60_000;

/** What a poll came to. `answers` in the order of the poll. */
export interface PollCount {
  question: string;
  answers: readonly { text: string; votes: number }[];
}

/** What a workflow hears about how a poll ended. */
export type PollResult = Pick<NeutralEventOf<"discord.poll_ended">["data"], "question" | "winner" | "winnerVotes" | "totalVotes" | "isTie">;

/** The winner of a poll: at a tie the first of the answers with the most votes, and nobody when there are no votes. */
export function pollResult({ question, answers }: PollCount): PollResult {
  const winnerVotes = Math.max(0, ...answers.map(({ votes }) => votes));
  const best = winnerVotes > 0 ? answers.filter(({ votes }) => votes === winnerVotes) : [];
  return { question, winner: best[0]?.text ?? "", winnerVotes, totalVotes: answers.reduce((sum, { votes }) => sum + votes, 0), isTie: best.length > 1 };
}

/** One event for a poll, whoever hands it in and when: a poll ends once. `at` is when Discord posted the result. */
export function pollEnded(e: Omit<Happened, "member"> & { channel: DiscordRef; messageId: string; result: PollResult }): NeutralEventOf<"discord.poll_ended"> {
  const { question, winner, winnerVotes, totalVotes, isTie } = e.result;
  return {
    ...head(e, "poll", e.messageId),
    type: "discord.poll_ended",
    data: {
      server: named(e.server),
      channel: named(e.channel),
      messageId: e.messageId,
      question: cutText(question, POLL_TEXT_MAX),
      winner: cutText(winner, POLL_TEXT_MAX),
      winnerVotes,
      winnerPercent: totalVotes > 0 ? Math.min(100, Math.round((winnerVotes / totalVotes) * 100)) : 0,
      totalVotes,
      isTie,
    },
  };
}
