import { supabaseAdmin } from "@repo/supabase/next/admin";
import { getUserIdentities, identityAvatarUrl, identityDisplayName, type UserIdentity } from "@repo/supabase/queries/users/identity";
import type { CmsPerson } from "@/types/cms";

// Server-only. The admins behind a post's versions and comments.

/** Twitch name first, then the account name. Never the email address some accounts have as a name: null for those. */
export function cmsPersonName(identity: UserIdentity): string | null {
  return identity.twitch?.username ?? identityDisplayName(identity);
}

export function toCmsPerson(identity: UserIdentity | undefined): CmsPerson {
  if (!identity) return { name: "An admin", avatarUrl: null };
  return {
    name: cmsPersonName(identity) ?? "An admin",
    avatarUrl: identityAvatarUrl(identity),
  };
}

/** By user id. No id (an account deleted since) gives null: nobody can say who it was. */
export async function loadCmsPeople(ids: (string | null | undefined)[]): Promise<(id: string | null | undefined) => CmsPerson | null> {
  const identities = await getUserIdentities(
    supabaseAdmin,
    ids.filter((id) => typeof id === "string"),
  );
  return (id) => (id ? toCmsPerson(identities.get(id)) : null);
}
