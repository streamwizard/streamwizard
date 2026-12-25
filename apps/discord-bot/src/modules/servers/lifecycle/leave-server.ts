import { createServerLeaver } from "@repo/discord-api";
import { supabase } from "@repo/supabase";
import { listOwnedDiscordServers } from "@repo/supabase/queries/accounts/discord-servers";
import { markRoleChanges } from "@repo/supabase/queries/discord/servers/role-marks";
import { getServer } from "@repo/supabase/queries/discord/servers/servers";
import { env } from "@/lib/env";
import { getServerAccess } from "../access";

/** The dashboard waits 15 seconds for an answer, and leaving comes after this. */
const ROLES_BUDGET_MS = 8_000;

/**
 * Takes the roles the bot gave off again, as many as it can in a few seconds,
 * and leaves. Done as well when the bot wasn't there anymore. The only place
 * where the bot leaves a server, and it refuses StreamWizard's own.
 */
export async function leaveServer(guildId: string): Promise<void> {
  if ((await getServerAccess(guildId)).kind === "own") throw new Error("The bot doesn't leave StreamWizard's own server");

  const server = await getServer(supabase, guildId);
  const owned = server ? await listOwnedDiscordServers(supabase, server.user_id) : [];
  const givenRoles = owned.find((entry) => entry.guildId === guildId)?.givenRoles ?? [];
  const leave = createServerLeaver({
    ownGuildId: env.DISCORD_GUILD_ID,
    botToken: env.DISCORD_BOT_TOKEN,
    markRoles: (change) => markRoleChanges(supabase, change),
    rolesBudgetMs: ROLES_BUDGET_MS,
  });
  await leave({ guildId, givenRoles });
}
