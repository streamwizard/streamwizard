import { getGuildSettings } from "@repo/supabase/queries/discord/discord";
import type { AdminContext } from "@/lib/auth/admin-context";
import type { DiscordContext } from "@/lib/discord/api";

/** Takes the Verified Member role off a Discord account, where the server has one set. Throws when Discord refuses. */
export async function removeVerifiedRole(client: AdminContext["adminClient"], discord: DiscordContext, discordUserId: string): Promise<void> {
  const settings = await getGuildSettings(client, discord.guildId);
  if (settings?.verified_role_id) await discord.api.members.removeRole(discordUserId, settings.verified_role_id);
}
