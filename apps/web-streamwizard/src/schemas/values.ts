import { STATE_KEY_PATTERN, valueKey } from "@repo/workflows/catalog/state";
import { z } from "zod";

/** The saved values' inputs (actions/values). Keys follow the database's own rule; people only ever type names. */

export const stateKeySchema = z.string().trim().regex(STATE_KEY_PATTERN, "That value doesn't exist.");

/** A new value: its name, which also makes its key, and what it holds. */
export const newValueSchema = z
  .object({
    name: z.string().trim().min(1, "Give it a name.").max(60, "Keep the name under 60 characters."),
    kind: z.enum(["number", "text", "boolean"]),
    /** "Can go below 0". Only means something for a number. */
    allowNegative: z.boolean().default(false),
  })
  .transform((v) => ({ ...v, key: valueKey(v.name) }))
  .refine((v) => v.key !== "", { message: "Use at least one letter (a to z) or number in the name.", path: ["name"] });

/** A change to a channel value: what it is now, its settings, or both. What's left out stays. */
export const channelChangeSchema = z.object({
  key: stateKeySchema,
  value: z.string().max(2000, "Keep it under 2000 characters.").optional(),
  resetPolicy: z.enum(["never", "stream", "daily"]).optional(),
  allowNegative: z.boolean().optional(),
});

/** One step up or down, from the - and + of a counter. */
export const channelStepSchema = z.object({ key: stateKeySchema, by: z.union([z.literal(1), z.literal(-1)]) });

export const viewerSettingsSchema = z.object({ key: stateKeySchema, resetPolicy: z.enum(["never", "stream"]), allowNegative: z.boolean() });

const viewerIdSchema = z.string().regex(/^\d{1,20}$/, "That viewer doesn't exist.");

export const viewerValueSchema = z.object({ key: stateKeySchema, viewerId: viewerIdSchema, value: z.string().trim().max(500) });

export const viewerRefSchema = z.object({ key: stateKeySchema, viewerId: viewerIdSchema });

export const viewerListSchema = z.object({ key: stateKeySchema, search: z.string().trim().max(25).default("") });
