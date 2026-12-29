import { z } from "zod";

// What every event has around its data.

/** Where an event came from: a platform, the bot in a streamer's Discord server, or StreamWizard itself (a schedule, a camera on our ingest server). */
export const ProviderSchema = z.enum(["twitch", "streamwizard", "discord"]);
export type Provider = z.infer<typeof ProviderSchema>;

export const UserRefSchema = z.object({
  id: z.string().min(1),
  login: z.string(),
  name: z.string(),
});
export type UserRef = z.infer<typeof UserRefSchema>;

/** The shape of an event with this data. */
export function envelope<T extends string, D extends z.ZodObject>(type: T, data: D) {
  return z.object({
    type: z.literal(type),
    provider: ProviderSchema,
    id: z.string().min(1).max(200),
    broadcasterId: z.string().min(1),
    occurredAt: z.string().min(1),
    data,
  });
}

/** Longest text a command takes along. Every value of an event has to fit in the run's row. */
export const COMMAND_TEXT_MAX = 1000;
