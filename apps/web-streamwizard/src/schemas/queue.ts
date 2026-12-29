import { QueueSettingsSchema } from "@repo/commands/queue";
import { guidSchema, snowflakeSchema } from "@repo/schemas/ids";
import { z } from "zod";

/** The Queue tab's inputs (actions/commands/queue.ts). */
export const queueSettingsSchema = QueueSettingsSchema;
export const queueRoundSchema = z.number().int().min(0);
/** Somebody in the queue: their place in it, whatever platform they are from. */
export const queueViewerSchema = guidSchema;
/** The message with the Join button in Discord. Null: nowhere. */
export const queueCardSchema = z.object({ guildId: snowflakeSchema, channelId: snowflakeSchema.nullable() });
