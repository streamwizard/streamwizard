import { discordEmojiSchema, emojiForDisplay } from "@repo/schemas/discord-emoji";
import { z } from "zod";
import { DiscordIdOrValueSchema, DiscordPingSchema, DiscordValueSchema } from "./discord-fields";
import { DISCORD_BOT_STEP, MESSAGE_OUTPUTS, PING_FIELD } from "./discord-messages";
import { defineAction, type StepDef } from "./types";

/**
 * Polls of Discord itself, in a channel of the streamer's server. Discord
 * counts the votes and ends the poll. The names say Discord, because the
 * Twitch polls (twitch-channel.ts) are in the same step list.
 */

/** Discord's own limits: it refuses the whole poll over anything beyond them. */
export const DISCORD_POLL_LIMITS = { question: 300, answer: 55, minAnswers: 2, maxAnswers: 10, minHours: 1, maxHours: 768 } as const;

/** The text around the values of a template, so what is certain to be in it. */
const ownText = (template: string) => template.replace(/\{\{[^{}]*\}\}/g, "");

export const DiscordPollAnswerSchema = z.object({
  text: z.string().trim().min(1, "Give every answer a text.").max(DISCORD_POLL_LIMITS.answer, `An answer has ${DISCORD_POLL_LIMITS.answer} characters at most.`),
  /** One of Discord's own or of a server, or "" for none. */
  emoji: z
    .string()
    .trim()
    .refine((emoji) => discordEmojiSchema.safeParse(emoji).success, "Use one emoji for an answer, or leave it empty.")
    .default(""),
});
export type DiscordPollAnswer = z.infer<typeof DiscordPollAnswerSchema>;

/** The answers as one line per answer reads them. */
export const pollAnswerText = ({ text, emoji }: DiscordPollAnswer): string => [emojiForDisplay(emoji), text].filter(Boolean).join(" ");

export const discordCreatePoll = defineAction({
  ...DISCORD_BOT_STEP,
  type: "discord.create_poll",
  category: "Chat",
  label: "Start a Discord poll",
  icon: "list-checks",
  help: "The bot posts a poll in a channel of your Discord server. Discord counts the votes and ends it by itself.",
  config: z.object({
    channelId: DiscordIdOrValueSchema,
    /** A template. The engine cuts it to Discord's limit once its values are filled in. */
    question: z
      .string()
      .trim()
      .min(1)
      .max(1000)
      .refine((question) => ownText(question).length <= DISCORD_POLL_LIMITS.question, `The question has ${DISCORD_POLL_LIMITS.question} characters at most.`),
    answers: z.array(DiscordPollAnswerSchema).min(DISCORD_POLL_LIMITS.minAnswers).max(DISCORD_POLL_LIMITS.maxAnswers),
    hours: z.number().int("Fill in whole hours.").min(DISCORD_POLL_LIMITS.minHours).max(DISCORD_POLL_LIMITS.maxHours).default(24),
    multiple: z.boolean().default(false),
    ping: DiscordPingSchema,
  }),
  fields: [
    { key: "channelId", label: "Channel", input: "discord_channel" },
    { key: "question", label: "Question", input: "template", testTagged: true, help: `Discord keeps the first ${DISCORD_POLL_LIMITS.question} characters.` },
    { key: "answers", label: "Answers", input: "discord_answers", min: DISCORD_POLL_LIMITS.minAnswers, max: DISCORD_POLL_LIMITS.maxAnswers },
    { key: "hours", label: "How long (hours)", input: "number", min: DISCORD_POLL_LIMITS.minHours, max: DISCORD_POLL_LIMITS.maxHours, help: "From 1 hour to 768 hours, which is 32 days." },
    { key: "multiple", label: "People can pick more than one answer", input: "boolean" },
    PING_FIELD,
  ],
  initialConfig: {
    question: "",
    answers: [
      { text: "Yes", emoji: "" },
      { text: "No", emoji: "" },
    ],
    hours: 24,
    multiple: false,
    ping: "",
  },
  outputs: MESSAGE_OUTPUTS.map((output) => (output.discordMessage ? { ...output, discordPoll: true as const } : { ...output, label: "Link to the poll" })),
  summary: (c) => `Discord poll: ${c.question}`,
});

export const discordEndPoll = defineAction({
  ...DISCORD_BOT_STEP,
  type: "discord.end_poll",
  category: "Chat",
  label: "End the Discord poll now",
  icon: "list-x",
  help: "End a Discord poll this workflow started, before its time is up. Everybody then sees the result.",
  config: z.object({ messageId: DiscordValueSchema }),
  fields: [{ key: "messageId", label: "Poll", input: "discord_poll", help: "A Discord poll from an earlier step." }],
  summary: () => "End the Discord poll",
});

export const DISCORD_POLL_STEPS: readonly StepDef[] = [discordCreatePoll, discordEndPoll];
