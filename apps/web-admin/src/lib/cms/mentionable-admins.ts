import { reportError } from "@repo/sentry";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { listAdminIds } from "@repo/supabase/queries/auth/roles";
import { getUserIdentities } from "@repo/supabase/queries/users/identity";
import { cmsPersonName, toCmsPerson } from "@/lib/cms/people";
import { mentionedIn } from "@/lib/cms/mentions";
import type { CmsMentionOption } from "@/types/cms";

// Server-only. Who can be mentioned in a comment: every other admin with a name to call them by.

export async function loadMentionableAdmins(actor: string): Promise<CmsMentionOption[]> {
  const identities = await getUserIdentities(supabaseAdmin, await listAdminIds(supabaseAdmin));
  const named = [...identities.values()].flatMap((identity) => {
    const name = cmsPersonName(identity);
    return name ? [{ identity, name }] : [];
  });
  const isShared = (name: string) => named.filter((other) => other.name.toLowerCase() === name.toLowerCase()).length > 1;
  return named
    .filter(({ identity }) => identity.userId !== actor)
    .map(({ identity, name }) => ({
      ...toCmsPerson(identity),
      id: identity.userId,
      problem: isShared(name) ? "shared-name" : identity.discord ? null : "no-discord",
    }));
}

/** The admins `body` mentions. Empty when they can't be looked up: the comment matters more. */
export async function findMentions(body: string, actor: string): Promise<string[]> {
  if (!body.includes("@")) return [];
  try {
    return mentionedIn(body, await loadMentionableAdmins(actor));
  } catch (error) {
    reportError(error, "cms.comment-mentions");
    return [];
  }
}
