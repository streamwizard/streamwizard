"use server";

import { getTwitchScopes } from "@repo/supabase/queries/twitch/scopes";
import { TWITCH_SCOPE_FEATURES, hasTwitchFeature, type TwitchScopeFeature } from "@repo/schemas/twitch-scopes";
import { tryAuthContext } from "@/lib/auth";
import { orNull } from "@/lib/or-null";

/**
 * The Twitch feature sets the signed-in user's token carries in full. The
 * alert box reads it to tell an alert it can turn on from one that has to ask
 * Twitch first. Empty when signed out, not yet validated or not readable: then
 * every alert asks Twitch, which grants again what it granted before.
 */
export async function getTwitchFeatureGrants(): Promise<TwitchScopeFeature[]> {
  const ctx = await tryAuthContext();
  if (!ctx) return [];
  const scopes = (await orNull(getTwitchScopes(ctx.supabase), "twitch-grants.scopes", { userId: ctx.user.id })) ?? [];
  return TWITCH_SCOPE_FEATURES.filter((feature) => hasTwitchFeature(scopes, feature));
}
