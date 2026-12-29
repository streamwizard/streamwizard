import { z } from "zod";
import { describeSchedule, ScheduleSchema } from "../schedule/schedule";
import {
  DiscordForumSchema,
  DiscordIdOrValueSchema,
  DiscordPingSchema,
  DiscordServerSchema,
  DiscordTagsSchema,
  DiscordValueSchema,
  EMPTY_MESSAGE,
  FORUM_TAGS_MAX,
  MESSAGE_FIELDS,
  messageHasContent,
  messageShape,
} from "./discord-fields";
import { defineAction, type FieldDef, type OutputDef, type StepDef } from "./types";

/**
 * What our bot posts in the streamer's Discord server: messages, forum posts,
 * threads and server events. The caps on texts are structural only: the engine cuts the
 * filled in text to Discord's own limits.
 *
 * A text never pings. Who gets a ping is a setting of its own, and a test
 * pings nobody.
 */

/** What every step in this server has. */
export const DISCORD_BOT_STEP = { kind: "action", provider: "discord", requires: { product: "discord_bot" } } as const;

export const MESSAGE_OUTPUTS: readonly OutputDef[] = [
  { key: "messageId", label: "Discord message id", type: "string", discordMessage: true, hidden: true },
  { key: "url", label: "Link to the message", type: "string" },
];

export const PING_FIELD: FieldDef = { key: "ping", label: "Who gets a ping", input: "discord_ping", help: "The ping goes above the message. A test pings nobody." };

export const discordSendMessage = defineAction({
  ...DISCORD_BOT_STEP,
  type: "discord.send_message",
  category: "Chat",
  label: "Send a Discord message",
  icon: "message-circle",
  help: "The bot posts a message in a channel of your Discord server, with an embed and buttons if you like.",
  config: z
    .object({
      channelId: DiscordIdOrValueSchema,
      ...messageShape,
      ping: DiscordPingSchema,
      /** Only counts in an announcement channel. */
      sendToFollowers: z.boolean().default(false),
    })
    .refine(messageHasContent, { message: EMPTY_MESSAGE }),
  fields: [
    { key: "channelId", label: "Channel", input: "discord_channel" },
    MESSAGE_FIELDS.text,
    MESSAGE_FIELDS.embed,
    MESSAGE_FIELDS.buttons,
    PING_FIELD,
    {
      key: "sendToFollowers",
      label: "Also send to servers that follow this channel",
      input: "boolean",
      inAnnouncementsOnly: "channelId",
      help: "Discord lets about 10 posts an hour through. The rest are only in your own channel. A test isn't sent to them.",
    },
  ],
  initialConfig: { text: "", embed: null, buttons: [], ping: "" },
  outputs: MESSAGE_OUTPUTS,
  summary: (c) => `Send in Discord: ${c.text || c.embed?.title || "an embed"}`,
});

/** A step of its own: a post is a title and a message in one, and only a forum takes it. */
export const discordCreateForumPost = defineAction({
  ...DISCORD_BOT_STEP,
  type: "discord.create_forum_post",
  category: "Chat",
  label: "Make a Discord forum post",
  icon: "messages-square",
  help: "The bot starts a post in a forum of your Discord server. Pick the new post as the channel of a later message to answer in it.",
  config: z
    .object({
      channelId: DiscordForumSchema,
      /** A template. The engine cuts it to Discord's 100 characters. */
      title: z.string().trim().min(1).max(400),
      tagIds: DiscordTagsSchema,
      ...messageShape,
      ping: DiscordPingSchema,
    })
    .refine(messageHasContent, { message: EMPTY_MESSAGE }),
  fields: [
    { key: "channelId", label: "Forum", input: "discord_forum", clears: ["tagIds"] },
    { key: "title", label: "Title", input: "template", testTagged: true, help: "Discord keeps the first 100 characters." },
    { key: "tagIds", label: "Tags", input: "discord_tags", max: FORUM_TAGS_MAX },
    MESSAGE_FIELDS.text,
    MESSAGE_FIELDS.embed,
    MESSAGE_FIELDS.buttons,
    PING_FIELD,
  ],
  initialConfig: { title: "", tagIds: [], text: "", embed: null, buttons: [], ping: "" },
  outputs: [
    { key: "messageId", label: "Discord message id", type: "string", discordMessage: true, hidden: true },
    { key: "threadId", label: "Discord post id", type: "string", discordChannel: "New forum post", hidden: true },
    { key: "url", label: "Link to the post", type: "string" },
  ],
  summary: (c) => `Forum post: ${c.title}`,
});

export const discordEditMessage = defineAction({
  ...DISCORD_BOT_STEP,
  type: "discord.edit_message",
  category: "Chat",
  label: "Edit a Discord message",
  icon: "pencil",
  help: "Replace a message this workflow sent earlier with a new one, like closing a vote. What you leave out here goes away, buttons too. An edit never pings.",
  config: z.object({ messageId: DiscordValueSchema, ...messageShape }).refine(messageHasContent, { message: EMPTY_MESSAGE }),
  fields: [{ key: "messageId", label: "Message", input: "discord_message", help: "A message from an earlier step." }, { ...MESSAGE_FIELDS.text, label: "New message" }, MESSAGE_FIELDS.embed, MESSAGE_FIELDS.buttons],
  initialConfig: { text: "", embed: null, buttons: [] },
  outputs: MESSAGE_OUTPUTS,
  summary: (c) => `Edit in Discord: ${c.text || c.embed?.title || "an embed"}`,
});

export const discordDeleteMessage = defineAction({
  ...DISCORD_BOT_STEP,
  type: "discord.delete_message",
  category: "Chat",
  label: "Delete a Discord message",
  icon: "message-square-x",
  help: "Delete a message this workflow sent earlier. A forum post goes with every answer in it.",
  config: z.object({ messageId: DiscordValueSchema }),
  fields: [{ key: "messageId", label: "Message", input: "discord_message", help: "A message from an earlier step." }],
  summary: () => "Delete a Discord message",
});

export const discordPinMessage = defineAction({
  ...DISCORD_BOT_STEP,
  type: "discord.pin_message",
  category: "Chat",
  label: "Pin a Discord message",
  icon: "pin",
  help: "Pin a message this workflow sent earlier. Discord shows a line about it in the channel.",
  config: z.object({ messageId: DiscordValueSchema }),
  fields: [{ key: "messageId", label: "Message", input: "discord_message", help: "A message from an earlier step." }],
  summary: () => "Pin a Discord message",
});

/** Why a setting that only counts with another one is missing. `settingProblems` turns it into "Pick something for …". */
const missing = (path: string) => ({ code: "custom" as const, path: [path], message: "Required" });

export const discordCreateThread = defineAction({
  ...DISCORD_BOT_STEP,
  type: "discord.create_thread",
  category: "Chat",
  label: "Start a Discord thread",
  icon: "message-circle-more",
  help: "Start a thread in a channel, or under a message this workflow sent. Pick the new thread as the channel of a later message to post in it.",
  config: z
    .object({
      under: z.enum(["channel", "message"]).default("channel"),
      channelId: DiscordIdOrValueSchema.or(z.literal("")).default(""),
      messageId: DiscordValueSchema.or(z.literal("")).default(""),
      /** A template. The engine cuts it to Discord's 100 characters. */
      name: z.string().trim().min(1).max(400),
    })
    .superRefine((c, ctx) => {
      if (c.under === "channel" && c.channelId === "") ctx.addIssue(missing("channelId"));
      if (c.under === "message" && c.messageId === "") ctx.addIssue(missing("messageId"));
    }),
  fields: [
    {
      key: "under",
      label: "Where",
      input: "select",
      options: [
        { value: "channel", label: "In a channel" },
        { value: "message", label: "Under a message of this workflow" },
      ],
    },
    { key: "channelId", label: "Channel", input: "discord_channel", showWhen: { key: "under", in: ["channel"] } },
    { key: "messageId", label: "Message", input: "discord_message", help: "A message from an earlier step.", showWhen: { key: "under", in: ["message"] } },
    { key: "name", label: "Thread name", input: "template", help: "Discord keeps the first 100 characters." },
  ],
  initialConfig: { under: "channel", channelId: "", messageId: "" },
  outputs: [
    { key: "threadId", label: "Discord thread id", type: "string", discordChannel: "New thread", hidden: true },
    { key: "url", label: "Link to the thread", type: "string" },
  ],
  summary: (c) => `Start the thread ${c.name}`,
});

/** How long a server event can be: 15 minutes to a day. */
export const EVENT_MINUTES = { min: 15, max: 1440 } as const;

export const discordCreateEvent = defineAction({
  ...DISCORD_BOT_STEP,
  type: "discord.create_event",
  skippedInTest: "No event is made in your Discord server in a test run.",
  category: "Schedule",
  label: "Add a Discord event",
  icon: "calendar-plus",
  help: "Put an event in your Discord server, on the next of the days you pick. People who press Interested get a reminder from Discord.",
  config: z.object({
    name: z.string().trim().min(1).max(400),
    description: z.string().trim().max(4000).default(""),
    when: ScheduleSchema,
    minutes: z.number().int().min(EVENT_MINUTES.min).max(EVENT_MINUTES.max).default(120),
    /** "" is a link to the streamer's Twitch channel. */
    location: z.string().trim().max(400).default(""),
    serverId: DiscordServerSchema,
  }),
  fields: [
    { key: "name", label: "Name", input: "template", help: "Discord keeps the first 100 characters." },
    { key: "description", label: "Description", input: "template" },
    { key: "when", label: "On the next", input: "schedule" },
    { key: "minutes", label: "How long (minutes)", input: "number", min: EVENT_MINUTES.min, max: EVENT_MINUTES.max },
    { key: "location", label: "Where", input: "template", placeholder: "Your Twitch channel", advanced: true },
    { key: "serverId", label: "Server", input: "discord_server", help: "Leave empty for the server that started the workflow, or your only one." },
  ],
  initialConfig: { when: { days: [1], time: "20:00", timeZone: "UTC" }, minutes: 120 },
  outputs: [
    { key: "url", label: "Link to the event", type: "string" },
    { key: "startsAt", label: "Starts at", type: "string" },
  ],
  summary: (c) => `Discord event: next ${describeSchedule(c.when)}`,
});

export const DISCORD_MESSAGE_STEPS: readonly StepDef[] = [
  discordSendMessage,
  discordEditMessage,
  discordDeleteMessage,
  discordPinMessage,
  discordCreateThread,
  discordCreateForumPost,
  discordCreateEvent,
];
