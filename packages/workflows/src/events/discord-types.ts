import { snowflakeSchema } from "@repo/schemas/ids";
import { z } from "zod";
import { COMMAND_TEXT_MAX, envelope, UserRefSchema } from "./envelope";

/** A question or an answer of a Discord poll. Discord allows 300 characters. */
export const POLL_TEXT_MAX = 300;

/** A server, channel, role or member in Discord. `name` is the one people see there (a member's nickname). */
export const DiscordRefSchema = z.object({ id: snowflakeSchema, name: z.string().max(100) });
export type DiscordRef = z.infer<typeof DiscordRefSchema>;

/** The most roles a Discord server can have, so nobody has more. */
export const MEMBER_ROLES_MAX = 250;

/**
 * Who did it, and what the bot knew about them at that moment. A fact that
 * isn't there is one the bot didn't know: an event from before it was sent
 * along, or a member Discord told only half of. That never means "no".
 */
export const DiscordMemberSchema = DiscordRefSchema.extend({
  /** Without the role everybody has. */
  roles: z.array(DiscordRefSchema).max(MEMBER_ROLES_MAX).optional(),
  /** When they came into this server. */
  joinedAt: z.string().min(1).optional(),
  /** When they made their Discord account. */
  accountCreatedAt: z.string().min(1).optional(),
  isBoosting: z.boolean().optional(),
});
export type DiscordMember = z.infer<typeof DiscordMemberSchema>;

/**
 * What happens in a streamer's Discord server. `broadcasterId` stays the
 * streamer's own Twitch channel, so the Twitch steps of a workflow work after
 * a Discord trigger. The member is `member` and never `user`: `user` is a
 * Twitch account everywhere, and these ids mean nothing on Twitch.
 */
const inServer = { server: DiscordRefSchema, member: DiscordMemberSchema };

/** Someone used a slash command that a workflow added. */
export const DiscordCommandEventSchema = envelope(
  "discord.command_used",
  z.object({
    ...inServer,
    channel: DiscordRefSchema,
    /** The command's name without the "/". */
    command: z.string().min(1).max(32),
    /** What they typed with it, "" when they typed nothing or the command takes no text. */
    text: z.string().max(COMMAND_TEXT_MAX),
  }),
);

/** Someone pressed a workflow button under a message. */
export const DiscordButtonEventSchema = envelope(
  "discord.button_clicked",
  z.object({
    ...inServer,
    channel: DiscordRefSchema,
    /** The message the button is under. */
    messageId: snowflakeSchema,
    /** The button's name, which isn't its text. */
    button: z.string().min(1).max(32),
  }),
);

/** An invite link. `name` is what the streamer calls it, or its code. */
export const DiscordInviteSchema = z.object({ code: z.string().min(1).max(100), name: z.string().min(1).max(100) });
export type DiscordInvite = z.infer<typeof DiscordInviteSchema>;

export const DiscordMemberJoinedEventSchema = envelope(
  "discord.member_joined",
  z.object({
    ...inServer,
    /** The link they came in with. Not there: nobody knows, or no workflow asks. That never means "without a link". */
    invite: DiscordInviteSchema.optional(),
  }),
);
export const DiscordMemberLeftEventSchema = envelope("discord.member_left", z.object(inServer));
/** Someone accepted the server's rules: with the bot's button or on Discord's own rules screen. */
export const DiscordRulesAgreedEventSchema = envelope("discord.rules_agreed", z.object(inServer));
export const DiscordServerBoostedEventSchema = envelope("discord.server_boosted", z.object(inServer));
export const DiscordRoleGainedEventSchema = envelope("discord.role_gained", z.object({ ...inServer, role: DiscordRefSchema }));
export const DiscordRoleLostEventSchema = envelope("discord.role_lost", z.object({ ...inServer, role: DiscordRefSchema }));

/** A member of the server linked their Twitch account: the one event that has both accounts. */
export const DiscordAccountLinkedEventSchema = envelope("discord.account_linked", z.object({ ...inServer, user: UserRefSchema }));

/** A poll in the server is over: only the totals, never who voted for what. It has no member: nobody did this. */
export const DiscordPollEndedEventSchema = envelope(
  "discord.poll_ended",
  z.object({
    server: DiscordRefSchema,
    channel: DiscordRefSchema,
    /** The message with the poll. */
    messageId: snowflakeSchema,
    question: z.string().max(POLL_TEXT_MAX),
    /** The answer with the most votes; at a tie the first of them. "" when nobody voted. */
    winner: z.string().max(POLL_TEXT_MAX),
    winnerVotes: z.number().int().min(0),
    /** Of all votes, rounded. */
    winnerPercent: z.number().int().min(0).max(100),
    totalVotes: z.number().int().min(0),
    /** More than one answer has the most votes. False when nobody voted. */
    isTie: z.boolean(),
  }),
);

/**
 * Someone came into a voice channel of the server, or left it. Moving to another
 * one is both. A channel the bot made for somebody counts as its lobby, so
 * `voice` is the lobby then.
 */
export const DiscordVoiceJoinedEventSchema = envelope("discord.voice_joined", z.object({ ...inServer, voice: DiscordRefSchema }));
export const DiscordVoiceLeftEventSchema = envelope("discord.voice_left", z.object({ ...inServer, voice: DiscordRefSchema }));
