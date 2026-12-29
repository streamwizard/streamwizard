import { TimerSchema } from "@repo/commands/timers";
import { guidSchema } from "@repo/schemas/ids";
import { z } from "zod";

/** The Timers tab's inputs (actions/commands/timers.ts). `id` null makes a new one. */
export const saveTimerSchema = z.object({ id: guidSchema.nullable(), timer: TimerSchema });
export const switchTimerSchema = z.object({ id: guidSchema, enabled: z.boolean() });
export const timerIdSchema = guidSchema;
