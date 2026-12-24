import { z } from "zod";
import { guidSchema, SNOWFLAKE_PATTERN } from "@repo/schemas/ids";
import {
  findUnknownVoicePlaceholders,
  VOICE_NAME_PLACEHOLDERS,
  VOICE_NAME_TEMPLATE_MAX,
  VOICE_STAFF_ROLES_MAX,
  VOICE_USER_LIMIT_MAX,
} from "@repo/supabase/queries/discord/voice";
import { discordServerSchema } from "@/schemas/discord";

const picked = (missing: string) => z.string(missing).regex(SNOWFLAKE_PATTERN, missing);
const PLACES = `Fill in a whole number from 1 to ${VOICE_USER_LIMIT_MAX}, or leave it empty for no limit.`;
const NAMES = VOICE_NAME_PLACEHOLDERS.map(({ key }) => `{${key}}`).join(" and ");

export const voiceLobbySchema = discordServerSchema
  .extend({
    /** Left out: a new lobby. */
    lobbyId: guidSchema.optional(),
    channelId: picked("Pick the voice channel people join."),
    /** Null: next to the lobby. */
    categoryId: picked("Pick the category the new channels go in.").nullable(),
    nameTemplate: z
      .string()
      .trim()
      .min(1, "Fill in a name for the new channels.")
      .max(VOICE_NAME_TEMPLATE_MAX, `Keep the name under ${VOICE_NAME_TEMPLATE_MAX + 1} characters.`)
      .refine((name) => findUnknownVoicePlaceholders(name).length === 0, `Between { and } the name can only have ${NAMES}.`),
    /** Null: no limit. */
    userLimit: z.int(PLACES).min(1, PLACES).max(VOICE_USER_LIMIT_MAX, PLACES).nullable(),
    remember: z.boolean(),
  })
  .strict();
export type VoiceLobbyForm = Omit<z.input<typeof voiceLobbySchema>, "guildId" | "lobbyId">;

export const voiceLobbyIdSchema = discordServerSchema.extend({ lobbyId: guidSchema }).strict();

export const voiceStaffSchema = discordServerSchema
  .extend({ staffRoleIds: z.array(picked("Pick a role.")).max(VOICE_STAFF_ROLES_MAX, `Pick ${VOICE_STAFF_ROLES_MAX} roles at most.`) })
  .strict();
export type VoiceStaffForm = Omit<z.input<typeof voiceStaffSchema>, "guildId">;
