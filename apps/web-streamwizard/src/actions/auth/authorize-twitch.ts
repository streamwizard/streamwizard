"use server";

import { redirect } from "next/navigation";
import { headers } from "next/headers";

import type { TwitchScopeFeature } from "@repo/schemas/twitch-scopes";
import { countActionError } from "@/lib/action-error";
import { tryAuthContext } from "@/lib/auth";
import { reportAndRedirect } from "@/lib/report-redirect";
import { safeNextPath } from "@repo/supabase/auth/safe-next-path";
import { twitchAuthorizationUrl } from "@/lib/twitch/twitch-authorize";
import { authorizeTwitchFeatureSchema } from "@/schemas/auth";

/**
 * Re-run the Twitch authorization so the stored token gains the scopes of one
 * or more features. Twitch issues a token with exactly the scopes of this request, so
 * it asks for base, every product set the account is entitled to and every
 * free set it already granted, plus the ones that triggered it. Scopes the
 * user granted before are approved without a consent screen, so for a
 * returning user this is a redirect bounce.
 *
 * The callback route overwrites the stored tokens and records the new scopes.
 */
export async function authorizeTwitchFeature(features: (TwitchScopeFeature | "base")[], next?: string | null) {
  const ctx = await tryAuthContext();
  if (!ctx) redirect("/login");
  const { supabase } = ctx;

  const parsed = authorizeTwitchFeatureSchema.safeParse({ features, next });
  if (!parsed.success) redirect("/dashboard");

  const safeNext = safeNextPath(parsed.data.next) ?? "/dashboard";

  const headersList = await headers();
  const origin = headersList.get("origin");

  let url: string | null;
  try {
    url = await twitchAuthorizationUrl(supabase, { requested: parsed.data.features, next: safeNext, origin: origin ?? "" });
  } catch (error) {
    countActionError(error, "actions/twitch");
    reportAndRedirect(error, "/error?code=auth");
  }

  // A product set is only ever requested for an account that holds its
  // product, so this action cannot be used to widen consent past what the
  // account can use.
  redirect(url ?? safeNext);
}
