import { z } from "zod";

/**
 * Where the answer to a slash command goes. Discord gives each use of a command
 * its own token, which is all it takes to answer it, for a quarter of an hour.
 * The Discord bot keeps it in Redis (`@repo/workflow-intake`) and the engine's
 * "Answer the command" reads it. It is a secret, so it is never part of the
 * event: that one is stored with the run and shown in the history.
 */
export const DiscordAnswerSchema = z.object({ applicationId: z.string(), token: z.string() });
export type DiscordAnswerTo = z.infer<typeof DiscordAnswerSchema>;

/** A bit shorter than the 15 minutes Discord takes an answer, so a kept token still works. */
export const DISCORD_ANSWER_TTL_SECONDS = 14 * 60;

/** `eventId`: the "command.used" event it was used with. */
export const discordAnswerKey = (eventId: string): string => `wf:answer:${eventId}`;

/**
 * Who says the first thing after "thinking…": the step that answers, or the bot
 * when that takes long. Taken once, with SET NX. That text goes in the place of
 * "thinking…", and everything after it is a new message.
 */
export const firstAnswerKey = (eventId: string): string => `${discordAnswerKey(eventId)}:first`;
