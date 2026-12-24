import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@repo/supabase";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { startDiscordLink } from "@repo/supabase/queries/users/user";

/**
 * Starts a Discord link for the signed-in user and gives the address of
 * Discord's consent page. `redirectTo` is our callback, which finishes the
 * link. Throws when it can't be started.
 */
export async function discordConsentUrl(supabase: SupabaseClient<Database>, userId: string, redirectTo: string): Promise<string> {
  await startDiscordLink(supabaseAdmin, userId);
  const { error, data } = await supabase.auth.linkIdentity({
    provider: "discord",
    options: {
      redirectTo,
      // The Verified Member role is granted directly by the bot (see
      // roles.ts) once we have the user's Discord ID, so we only need enough
      // scope to link the identity.
      scopes: "identify",
    },
  });
  if (error) throw error;
  return data.url;
}
