import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { reportError } from "@repo/sentry";
import { TtlCache } from "@repo/ttl-cache";
import type { Database } from "@repo/supabase";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { getDiscordUserIdForUser, getGuildSettings } from "@repo/supabase/queries/discord/discord";
import { env } from "@/lib/env";
import { getGuildMemberRoleIds } from "./roles";
import type { DiscordStatusDeps } from "./discord-status";

// The guild's role id changes only when an admin edits the guild settings.
const verifiedRoleIds = new TtlCache<{ id: string | null }>({ ttlMs: 5 * 60_000, maxEntries: 1 });
// Short, so "Check again" after joining sees the new role within half a
// minute, while page loads and refreshes in between reuse one Discord call.
const memberRoles = new TtlCache<{ roles: string[] | null }>({ ttlMs: 30_000, maxEntries: 5000 });
// A slow Discord must not hold up the dashboard; getDiscordStatus reads a
// timeout as "not a member yet".
const DISCORD_TIMEOUT_MS = 3_000;

function withTimeout<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Discord member lookup timed out")), DISCORD_TIMEOUT_MS);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** The real reads behind getDiscordStatus, for the signed-in user's own client. */
export function discordStatusDeps(supabase: SupabaseClient<Database>): DiscordStatusDeps {
  return {
    getDiscordUserId: (userId) =>
      getDiscordUserIdForUser(supabase, userId).catch((error: unknown) => {
        reportError(error, "discord.account-lookup", { userId });
        return null;
      }),
    getVerifiedRoleId: async () =>
      (
        await verifiedRoleIds.fetch(env.DISCORD_GUILD_ID, async () => ({
          id: (await getGuildSettings(supabaseAdmin, env.DISCORD_GUILD_ID))?.verified_role_id ?? null,
        }))
      )?.id ?? null,
    getMemberRoleIds: async (discordUserId) =>
      (
        await memberRoles.fetch(discordUserId, async () => ({
          roles: await withTimeout(getGuildMemberRoleIds(discordUserId)),
        }))
      )?.roles ?? null,
  };
}
