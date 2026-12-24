import { z } from "zod";
import { guidSchema, SNOWFLAKE_PATTERN } from "@repo/schemas/ids";
import { ROLE_GRANT_DAYS_MAX } from "@repo/supabase/queries/discord/servers/role-grants";
import { NO_DAYS, NO_ROLE } from "@/lib/discord/roles/reward-draft";
import { TWITCH_ROLE_SLOTS } from "@/lib/discord/roles/twitch-roles";
import { discordServerSchema } from "@/schemas/discord";

const roleSchema = z.string(NO_ROLE).regex(SNOWFLAKE_PATTERN, NO_ROLE);
/** Null: the role stays. */
const daysSchema = z.int(NO_DAYS).min(1, NO_DAYS).max(ROLE_GRANT_DAYS_MAX, NO_DAYS).nullable();

/** The rows that changed, each with its role or null for none. A row that isn't in it stays as it is. */
export const twitchRolesSchema = discordServerSchema
  .extend({ roles: z.partialRecord(z.enum(TWITCH_ROLE_SLOTS), roleSchema.nullable()) })
  .strict();

export const newRewardRoleSchema = discordServerSchema
  .extend({ rewardId: z.guid("Pick a reward first."), roleId: roleSchema, days: daysSchema })
  .strict();

/** Another reward is another rule, so that one stays the same. */
export const changeRewardRoleSchema = discordServerSchema
  .extend({ ruleId: guidSchema, roleId: roleSchema, days: daysSchema })
  .strict();

export const rewardRoleIdSchema = discordServerSchema.extend({ ruleId: guidSchema }).strict();

/** Null: nobody gets a role for being live. */
export const liveRoleSchema = discordServerSchema.extend({ roleId: roleSchema.nullable() }).strict();

/** Null takes the message away. */
export const linkMessageSchema = discordServerSchema
  .extend({ channelId: z.string().regex(SNOWFLAKE_PATTERN, "Pick a channel first.").nullable() })
  .strict();
