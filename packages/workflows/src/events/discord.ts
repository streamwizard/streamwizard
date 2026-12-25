import { cutText } from "../lib/text";
import { COMMAND_TEXT_MAX, type DiscordRef, type NeutralEventOf, type UserRef } from "./types";

/**
 * What the bot hands in for a streamer's Discord server. The ids are fixed by
 * what happened, so the same thing handed in twice (two bots during a deploy,
 * Discord sending it again) starts one run.
 *
 * Never hand in what a bot did, ours included, or a role change we made
 * ourselves (discord_role_marks): that is how a workflow would start itself.
 */

type Happened = {
  /** The streamer's own Twitch channel. */
  broadcasterId: string;
  server: DiscordRef;
  member: DiscordRef;
  /** When it happened. */
  at: Date;
};

const NAME_MAX = 100;

const named = ({ id, name }: DiscordRef): DiscordRef => ({ id, name: cutText(name, NAME_MAX) });

function head({ broadcasterId, at }: Happened, ...id: string[]) {
  return { provider: "discord" as const, id: id.join("-"), broadcasterId, occurredAt: at.toISOString() };
}

export function commandUsed(e: Happened & { interactionId: string; channel: DiscordRef; command: string; text: string }): NeutralEventOf<"discord.command_used"> {
  return {
    ...head(e, e.interactionId),
    type: "discord.command_used",
    data: { server: named(e.server), member: named(e.member), channel: named(e.channel), command: e.command, text: cutText(e.text.trim(), COMMAND_TEXT_MAX) },
  };
}

export function buttonClicked(e: Happened & { interactionId: string; channel: DiscordRef; messageId: string; button: string }): NeutralEventOf<"discord.button_clicked"> {
  return {
    ...head(e, e.interactionId),
    type: "discord.button_clicked",
    data: { server: named(e.server), member: named(e.member), channel: named(e.channel), messageId: e.messageId, button: e.button },
  };
}

/** `at` is Discord's own moment of joining, so somebody who leaves and comes back counts again. */
export function memberJoined(e: Happened): NeutralEventOf<"discord.member_joined"> {
  return {
    ...head(e, "joined", e.server.id, e.member.id, String(e.at.getTime())),
    type: "discord.member_joined",
    data: { server: named(e.server), member: named(e.member) },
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
    data: { server: named(e.server), member: named(e.member), role: named(e.role) },
  };
  return e.change === "gained" ? { ...rest, type: "discord.role_gained" } : { ...rest, type: "discord.role_lost" };
}

/** `at` is when the link was made (`linked_at`). One for each of the streamer's servers the person is in. */
export function accountLinked(e: Happened & { user: UserRef }): NeutralEventOf<"discord.account_linked"> {
  return {
    ...head(e, "linked", e.server.id, e.member.id, e.user.id, String(e.at.getTime())),
    type: "discord.account_linked",
    data: { server: named(e.server), member: named(e.member), user: e.user },
  };
}
