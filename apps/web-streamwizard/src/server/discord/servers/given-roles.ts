import "server-only";

import { parseBuiltMessage, parseTicketPanel, pickableRoles } from "@repo/discord-message";
import { reportError } from "@repo/sentry";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { listBuiltMessages } from "@repo/supabase/queries/discord/built-messages";
import type { DiscordServerSettings } from "@repo/supabase/queries/discord/servers/settings";
import { listTicketPanels } from "@repo/supabase/queries/discord/servers/ticket-panels";
import { listTwitchRoleIds } from "@/server/discord/messages/twitch-roles";

/**
 * The roles the bot gives to people by itself: for something on Twitch, to
 * whoever joins, or to whoever picks one in a message. Also while that is switched off,
 * because people keep a role they have. Never rejects: null when the database
 * didn't say. For a warning, so the page doesn't wait for it.
 */
export async function loadGivenRoleIds(settings: DiscordServerSettings): Promise<string[] | null> {
  const guildId = settings.guild_id;
  try {
    const [fromTwitch, messages, panels] = await Promise.all([
      listTwitchRoleIds(settings),
      listBuiltMessages(supabaseAdmin, guildId),
      listTicketPanels(supabaseAdmin, guildId),
    ]);
    const designs = [
      ...messages.flatMap(({ published, draft }) => [parseBuiltMessage(published), parseBuiltMessage(draft)]),
      ...panels.map(({ panel }) => parseTicketPanel(panel).message),
      parseBuiltMessage(settings.welcome_message),
    ];
    const fromMessages = designs.flatMap(pickableRoles).map(({ roleId }) => roleId);
    return [...new Set([...fromTwitch, ...(settings.join_role_id ? [settings.join_role_id] : []), ...fromMessages])];
  } catch (error) {
    reportError(error, "discord.given-roles", { guildId });
    return null;
  }
}
