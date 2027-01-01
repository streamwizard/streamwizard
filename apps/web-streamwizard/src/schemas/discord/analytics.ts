import { z } from "zod";
import { snowflakeSchema } from "@repo/schemas/ids";
import { CSV_SEPARATORS } from "@/lib/csv";
import { EXPORT_KINDS } from "@/lib/discord/analytics/export";
import { ANALYTICS_RANGES, ANALYTICS_VIEWS } from "@/lib/discord/analytics/periods";
import { discordServerSchema, timeZoneSchema } from "@/schemas/discord";

/** Discord allows 500 channels in a server. */
const CHANNELS_MAX = 500;

export const startAnalyticsSchema = discordServerSchema.extend({ timeZone: timeZoneSchema }).strict();

export const saveAnalyticsSchema = startAnalyticsSchema
  .extend({
    /** Whether each channel counts, by id. Only the ones that changed. */
    channels: z.record(snowflakeSchema, z.boolean()).refine((channels) => Object.keys(channels).length <= CHANNELS_MAX, "Those are too many channels."),
  })
  .strict();

const keysOf = <Key extends string>(ranges: readonly { key: Key }[]) => z.enum(ranges.map(({ key }) => key));

export const channelDaysSchema = discordServerSchema.extend({ channelId: snowflakeSchema, range: keysOf(ANALYTICS_RANGES) }).strict();

export const downloadAnalyticsSchema = discordServerSchema
  .extend({ view: keysOf(ANALYTICS_VIEWS), kind: z.enum(EXPORT_KINDS), separator: z.enum(CSV_SEPARATORS) })
  .strict();

export const membersSchema = discordServerSchema.extend({ view: keysOf(ANALYTICS_VIEWS) }).strict();

/** `channelId`: where the members are told about it. */
export const startMembersSchema = discordServerSchema.extend({ channelId: snowflakeSchema }).strict();

export const leaderboardSchema = discordServerSchema.extend({ enabled: z.boolean() }).strict();
