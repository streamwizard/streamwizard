import "server-only";

import type { SupabaseClient, User } from "@supabase/supabase-js";
import type { Database } from "@repo/supabase";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { deleteDiscordIntegration } from "@repo/supabase/queries/users/user";
import { track } from "@/lib/tracking/track";
import { revokeVerifiedRole } from "@/server/discord/roles";

/**
 * Drops the user's link to their Discord account, after its sign-in is gone:
 * the Verified Member role, the row, the event. Throws when the row can't be
 * deleted.
 */
export async function dropDiscordLink(supabase: SupabaseClient<Database>, user: User): Promise<void> {
  // Best-effort: a failure here must not block the disconnect itself.
  await revokeVerifiedRole(supabase, user.id);
  // Service role: users cannot delete the row themselves, so the role above
  // is always taken back first. The id comes from the session.
  await deleteDiscordIntegration(supabaseAdmin, user.id);
  await track("discord_unlinked", {}, user);
}
