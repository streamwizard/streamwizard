import { NextResponse } from "next/server";
import { createClient } from "@repo/supabase/next/server";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { linkDiscordIntegration } from "@repo/supabase/queries/users/user";
import { getGuildSettings } from "@repo/supabase/queries/discord/discord";
import { assignRole, DiscordMemberNotFoundError } from "@/server/discord/roles";
import { env } from "@/lib/env";
import { reportError } from "@repo/sentry";
import { track } from "@/lib/tracking/track";
import { safeNextPath } from "@repo/supabase/auth/safe-next-path";

export async function GET(request: Request) {
  const requestUrl = new URL(request.url);
  const { searchParams } = requestUrl;
  const isLocalEnv = env.NODE_ENV === "development";

  const origin = isLocalEnv
    ? requestUrl.origin
    : (env.NEXT_PUBLIC_BASE_URL ?? requestUrl.origin);

  const code = searchParams.get("code");
  const oauthError = searchParams.get("error");
  const next = safeNextPath(searchParams.get("next")) ?? "/dashboard/settings/integrations";

  const errorRedirect = (reason: string) =>
    NextResponse.redirect(`${origin}/auth/auth-code-error?provider=discord&reason=${reason}`);

  if (!code) {
    // Cancelling on Discord's consent screen during onboarding goes back to
    // the wizard's Discord step, where linking is optional, not to an error page.
    if (oauthError === "access_denied" && next.includes("onboarding=")) {
      return NextResponse.redirect(`${origin}${next}`);
    }
    // The database's rule for an address Discord hasn't confirmed (20270226200000).
    if (oauthError && searchParams.get("error_description") === "unverified_address") {
      return errorRedirect("unverified_address");
    }
    return errorRedirect(oauthError === "access_denied" ? "access_denied" : "missing_code");
  }

  const supabase = await createClient();
  const { error, data } = await supabase.auth.exchangeCodeForSession(code);

  if (error || !data) {
    return errorRedirect("exchange_failed");
  }

  const identityData = data.session.user.identities?.find((identity) => identity.provider === "discord")
    ?.identity_data;

  // Supabase normalizes Discord's profile into OIDC-ish claims, not Discord's own field
  // names: provider_id/sub (not user_id), full_name (not username), avatar_url (not avatar).
  if (!identityData?.provider_id || !identityData?.full_name) {
    return errorRedirect("missing_identity");
  }

  try {
    // The database reads the name and picture from this identity itself.
    await linkDiscordIntegration(supabase, identityData.provider_id);
  } catch (err) {
    // Postgres unique violation (23505) on integrations_discord_discord_user_id_key
    // means this Discord account is already linked to a *different* StreamWizard
    // account — that's not a transient failure, so "try again" won't help.
    const pgError = err as { code?: string; message?: string };
    if (pgError.code === "23505" && pgError.message?.includes("discord_user_id")) {
      return errorRedirect("already_linked");
    }
    reportError(err, "auth/callback/discord: linkDiscordIntegration failed");
    return errorRedirect("link_failed");
  }

  // Best-effort: the account link already succeeded above, so a failed role
  // grant shouldn't block the connect itself — but report it so we notice
  // if the bot's permissions or role hierarchy regress. The one expected
  // failure is the user OAuth'ing before joining the server, which we
  // surface to them instead of just logging. The bot's guildMemberAdd handler
  // retries the grant when they join, right before it sends the welcome
  // message: with welcome messages off, or without a usable welcome channel,
  // it doesn't.
  let roleStatus: "granted" | "pending_membership" | "failed" | "skipped" = "skipped";
  try {
    const settings = await getGuildSettings(supabaseAdmin, env.DISCORD_GUILD_ID);
    if (settings?.verified_role_id) {
      await assignRole(identityData.provider_id, settings.verified_role_id);
      roleStatus = "granted";
    } else {
      console.log(`[discord/callback] No verified_role_id configured for guild ${env.DISCORD_GUILD_ID}, skipping role grant.`);
    }
  } catch (roleErr) {
    if (roleErr instanceof DiscordMemberNotFoundError) {
      roleStatus = "pending_membership";
    } else {
      roleStatus = "failed";
      const { captureException } = await import("@sentry/nextjs");
      captureException(roleErr);
    }
  }

  await track(
    "discord_linked",
    {
      role_status: roleStatus,
      source: next.includes("onboarding") ? "onboarding" : "settings",
    },
    data.session.user,
    { profile: "update" },
  );

  const redirectUrl = new URL(`${origin}${next}`);
  if (roleStatus === "pending_membership" || roleStatus === "failed") {
    redirectUrl.searchParams.set("discordRole", roleStatus);
  }

  return NextResponse.redirect(redirectUrl);
}
