import { z } from "zod";
import { snowflakeSchema } from "@repo/schemas/ids";
import { DISCORD_SERVER_SWITCHES } from "@repo/supabase/queries/discord/servers/settings";

/** What every action about one Discord server starts from. */
export const discordServerSchema = z.object({ guildId: snowflakeSchema });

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
