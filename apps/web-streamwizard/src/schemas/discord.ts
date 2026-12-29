import { z } from "zod";
import { snowflakeSchema } from "@repo/schemas/ids";
import { DISCORD_SERVER_SWITCHES } from "@repo/supabase/queries/discord/servers/settings";
import { isValidTimeZone } from "@repo/supabase/queries/tickets/hours";

/** What every action about one Discord server starts from. */
export const discordServerSchema = z.object({ guildId: snowflakeSchema });

export const timeZoneSchema = z.string().max(64).refine(isValidTimeZone, "Pick a time zone.");

/** The server a visit to Discord starts at. */
export const discordVisitStartSchema = discordServerSchema.extend({
  /** What it is for, when that feature needs a permission the bot doesn't have yet. */
  feature: z.enum(DISCORD_SERVER_SWITCHES).optional(),
});

/** Without a server: a new one, which they pick at Discord. */
export const discordInstallSchema = discordVisitStartSchema.partial();

export const discordFeatureSchema = discordServerSchema.extend({
  feature: z.enum(DISCORD_SERVER_SWITCHES),
  enabled: z.boolean(),
});
