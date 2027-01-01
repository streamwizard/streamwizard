import { z } from "zod";
import { guidSchema, snowflakeSchema } from "@repo/schemas/ids";

// What our web apps ask the Discord bot to do in a streamer's server, and what
// it answers. Both sides import it: the bot mounts these paths and parses the
// bodies, the client in index.ts builds the requests and parses the answers.
//
// Every route is a POST with a JSON body, behind a service token that names the
// server or the viewer (scopes `discord-servers` and `discord-viewers`). The
// bot reads settings, designs and stored message ids from the database itself.
// The two sides deploy apart from each other, so a new field is optional on the
// side that reads it.

/** Scope `discord-servers`. The token's `guild` claim is the same as `:guildId`. */
export const SERVERS_PATH = "/internal/servers/:guildId";
/** Scope `discord-viewers`. The token's `viewer` claim is the same as `discordUserId` in the body. */
export const VIEWERS_PATH = "/internal/viewers";

/** `:id` in the paths below: a row in our database. */
export const routeIdSchema = guidSchema;

/** The rest of the path, what the bot accepts there and what it answers with a 200. */
interface BotRoute {
  path: string;
  body: z.ZodType;
  answer: z.ZodType;
}

/** For a message a server has once: `null` takes it away. */
const inChannelOrNot = {
  body: z.object({ channelId: snowflakeSchema.nullable() }),
  answer: z.object({ ok: z.literal(true), channelId: snowflakeSchema.nullable(), messageId: snowflakeSchema.nullable() }),
};
const nothing = z.object({});
const done = z.object({ ok: z.literal(true) });
const inChannel = z.object({ channelId: snowflakeSchema });
/** Where it is in Discord now, first message first. */
const posted = done.extend({ channelId: snowflakeSchema, messageIds: z.array(snowflakeSchema).min(1).max(50) });

/** Discord gives this many members in one answer. */
export const MEMBER_NAMES_MAX = 100;

export const SERVER_ROUTES = {
  /** Something about the server was saved: forget what is cached about it, and bring its commands up to date. */
  refresh: {
    path: "/refresh",
    body: z.object({
      /** Switches of discord_server_settings that just went on, without `_enabled` (`twitch_roles`), for a first pass
       *  right away. The bot skips a name it doesn't know. */
      switchedOn: z.array(z.string().min(1).max(40)).max(20).optional(),
    }),
    answer: done,
  },
  /** Leaves the server. Also done when the bot was no longer in it. */
  leave: { path: "/leave", body: nothing, answer: done },
  /** Posts the saved draft of a discord_built_messages row, or changes what is already posted. */
  publishMessage: { path: "/messages/:id/publish", body: inChannel, answer: posted },
  /** Takes the message out of Discord. The row stays, as a draft that can be posted again. Also done when it was already gone. */
  takeDownMessage: { path: "/messages/:id/take-down", body: nothing, answer: done },
  /** Takes the message out of Discord and deletes the row. Also done when it was already gone. */
  deleteMessage: { path: "/messages/:id/delete", body: nothing, answer: done },
  /** Posts or moves the "connect your Twitch account" message; `null` takes it away. */
  linkPanel: { path: "/link-panel", ...inChannelOrNot },
  /** Posts or moves the message with the Join button of the viewer queue; `null` takes it away. */
  queueCard: { path: "/queue-card", ...inChannelOrNot },
  /** Posts the saved welcome message in the welcome channel, as if the person who added the bot just joined. */
  testWelcome: { path: "/welcome-test", body: nothing, answer: inChannel.extend(done.shape) },
  /** Posts the saved leave message in its channel, as if the person who added the bot just left. */
  testLeave: { path: "/leave-test", body: nothing, answer: inChannel.extend(done.shape) },
  /** Posts the saved boost message in its channel, as if the person who added the bot just boosted. */
  testBoost: { path: "/boost-test", body: nothing, answer: inChannel.extend(done.shape) },
  /** The same for the birthday message, as if it is their birthday. */
  testBirthday: { path: "/birthday-test", body: nothing, answer: inChannel.extend(done.shape) },
  /** What members are called there, and their picture. Who isn't in the server is left out. */
  memberNames: {
    path: "/member-names",
    body: z.object({ userIds: z.array(snowflakeSchema).min(1).max(MEMBER_NAMES_MAX) }),
    answer: z.object({ members: z.array(z.object({ id: snowflakeSchema, name: z.string(), avatarUrl: z.url() })) }),
  },
  /** Posts the saved design of a discord_ticket_panels row, or changes what is already posted. */
  publishTicketPanel: { path: "/ticket-panels/:id/publish", body: inChannel, answer: posted },
  /** Takes the panel out of Discord. The row stays, without a channel. Also done when it was already gone. */
  removeTicketPanel: { path: "/ticket-panels/:id/remove", body: nothing, answer: done },
} as const satisfies Record<string, BotRoute>;

export const VIEWER_ROUTES = {
  /** This Discord account was just linked to a Twitch account. The bot answers first, then looks up which servers they are in. */
  linked: { path: "/linked", body: z.object({ discordUserId: snowflakeSchema }), answer: done },
} as const satisfies Record<string, BotRoute>;

/** Why the bot said no. */
export const BOT_REFUSAL_CODES = [
  /** The bot isn't in that server, or nobody added it there through StreamWizard. */
  "not_in_server",
  /** Nothing new may start in that server. */
  "ended",
  /** That message or panel is gone, or nothing was saved to post yet. */
  "not_found",
  /** The channel is gone, is the wrong kind, or the bot can't post there. Belongs next to the channel picker. */
  "channel",
  /** The same thing is being posted right now. */
  "busy",
  /** Discord doesn't accept the message as it is designed. */
  "design",
  /** Discord took only a part of it. Publishing again finishes it. */
  "partly_sent",
  "other",
] as const;
export type BotRefusalCode = (typeof BOT_REFUSAL_CODES)[number];

/**
 * The body of a refusal: a 4xx, or a 502 for `partly_sent`. `error` is a
 * sentence for the person who pressed the button. An answer without a code
 * (bad token, bad body, a crash) isn't one: the client reports it instead of
 * showing it.
 */
export const botRefusalSchema = z.object({
  error: z.string().min(1).max(500),
  code: z
    .string()
    .min(1)
    .max(40)
    .transform((code): BotRefusalCode => BOT_REFUSAL_CODES.find((known) => known === code) ?? "other"),
});
export type BotRefusal = z.output<typeof botRefusalSchema>;
