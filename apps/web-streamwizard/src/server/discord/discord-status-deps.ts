import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { reportError } from "@repo/sentry";
import type { Database } from "@repo/supabase";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { getDiscordUserIdForUser, getGuildSettings } from "@repo/supabase/queries/discord/discord";
import { env } from "@/lib/env";
import { getGuildMemberRoleIds } from "./roles";
import type { DiscordStatusDeps } from "./discord-status";

/** The real reads behind getDiscordStatus, for the signed-in user's own client. */
export function discordStatusDeps(supabase: SupabaseClient<Database>): DiscordStatusDeps {
  return {
    getDiscordUserId: (userId) =>
      getDiscordUserIdForUser(supabase, userId).catch((error: unknown) => {
        reportError(error, "discord.account-lookup", { userId });
        return null;
      }),
    getVerifiedRoleId: async () => (await getGuildSettings(supabaseAdmin, env.DISCORD_GUILD_ID))?.verified_role_id ?? null,
    getMemberRoleIds: getGuildMemberRoleIds,
  };
}
