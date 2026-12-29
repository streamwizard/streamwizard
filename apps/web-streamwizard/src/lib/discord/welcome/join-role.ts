import type { DiscordServerSettings } from "@repo/supabase/queries/discord/servers/settings";

/** Why a role that a Twitch rule or going live gives can't go to everybody who joins. */
export const ROLE_FROM_TWITCH =
  "The bot gives this role for something on Twitch, so it can't go to everybody who joins. Pick another one.";

/** On the button under the rules, until the streamer picks their own words. The bot has the same (modules/welcome/agree.ts). */
export const AGREE_TEXT = "I agree";
/** What Discord takes on a button. */
export const AGREE_TEXT_MAX = 80;

/** New members get their role by agreeing to the rules. Without rules nobody could, so then it's right away. */
export const waitsForRules = (settings: Pick<DiscordServerSettings, "join_role_after_rules" | "rules_message_id">): boolean =>
  settings.join_role_after_rules && settings.rules_message_id !== null;
