import { QueueSettingsSchema } from "@repo/commands/queue";
import { z } from "zod";

/** The Queue tab's inputs (actions/commands/queue.ts). */
export const queueSettingsSchema = QueueSettingsSchema;
export const queueRoundSchema = z.number().int().min(0);
/** Somebody in the queue: their id at Twitch. */
export const queueViewerSchema = z.string().min(1).max(40);
