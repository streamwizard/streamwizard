import "server-only";

import { supabaseAdmin } from "@repo/supabase/next/admin";
import { type DiscordBuiltMessage, getBuiltMessage } from "@repo/supabase/queries/discord/built-messages";
import type { DiscordServerSettings } from "@repo/supabase/queries/discord/servers/settings";
import { messageStatus } from "@/lib/discord/messages/design";
import { waitsForRules } from "@/lib/discord/welcome/join-role";
import { saveDiscordSettings } from "@/server/discord/servers/save-settings";

/** The message with the rules, or null when none is picked. */
export const getRules = async ({ guild_id, rules_message_id }: DiscordServerSettings): Promise<DiscordBuiltMessage | null> =>
  rules_message_id ? getBuiltMessage(supabaseAdmin, guild_id, rules_message_id) : null;

/**
 * Before a message leaves Discord: when new members get their role by a button
 * under it, they get it right away from now on. Otherwise nobody would.
 */
export async function giveRoleWithout(settings: DiscordServerSettings, messageId: string): Promise<void> {
  if (settings.rules_message_id !== messageId || !waitsForRules(settings)) return;
  await saveDiscordSettings(settings, { join_role_after_rules: false });
}

/** The same after Discord took a message only in part, or not at all: the button is under the last part. */
export async function giveRoleIfButtonIsGone(settings: DiscordServerSettings, messageId: string): Promise<void> {
  if (settings.rules_message_id !== messageId || !waitsForRules(settings)) return;
  const rules = await getRules(settings);
  const status = rules && messageStatus(rules);
  if (status !== "posted" && status !== "changed") await giveRoleWithout(settings, messageId);
}
