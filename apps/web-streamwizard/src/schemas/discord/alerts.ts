import { z } from "zod";
import { guidSchema, SNOWFLAKE_PATTERN, snowflakeSchema } from "@repo/schemas/ids";
import { discordServerSchema } from "@/schemas/discord";
import { twitchIdSchema } from "@/schemas/ids";

/** What the database keeps of the text above an alert. */
export const ALERT_TEXT_MAX = 1500;

const NO_CHANNEL = "Pick the Discord channel the alert goes to.";
const channelSchema = z.string(NO_CHANNEL).regex(SNOWFLAKE_PATTERN, NO_CHANNEL);
const textSchema = z.string().trim().max(ALERT_TEXT_MAX, `The text can be ${ALERT_TEXT_MAX} characters at most.`);

const alertSettings = {
  channelId: channelSchema,
  text: textSchema,
  /** A role by its id. Null pings nobody. */
  ping: z.union([z.enum(["everyone", "here"]), snowflakeSchema]).nullable(),
  /** What happens to the post once the stream is over. */
  onEnd: z.enum(["update", "delete", "keep"]),
  /** Only counts in an announcement channel. */
  sendToFollowers: z.boolean(),
};

/** An alert for a channel that has none here yet, the streamer's own or somebody else's. */
export const addAlertSchema = discordServerSchema.extend({ broadcasterId: twitchIdSchema, ...alertSettings }).strict();
export type AlertSettings = Omit<z.output<typeof addAlertSchema>, "guildId" | "broadcasterId">;

export const alertIdSchema = discordServerSchema.extend({ alertId: guidSchema }).strict();
export const saveAlertSchema = alertIdSchema.extend(alertSettings).strict();
export const switchAlertSchema = alertIdSchema.extend({ enabled: z.boolean() }).strict();

/** A test post, of what is in the form right now. */
export const testAlertSchema = discordServerSchema.extend({ broadcasterId: twitchIdSchema, channelId: channelSchema, text: textSchema }).strict();
