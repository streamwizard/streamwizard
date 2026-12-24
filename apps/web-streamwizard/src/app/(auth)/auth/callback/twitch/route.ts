import { NextResponse } from "next/server";
// The client you created from the Server-Side Auth instructions
import { createClient } from "@repo/supabase/next/server";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { signOutBrowser } from "@repo/supabase/next/sign-out";
import checkEventSubscriptions from "@/server/twitch/eventsub/check-event-subscriptions";
import { encryptToken } from "@repo/supabase/crypto";
import { updateTwitchTokens } from "@repo/supabase/queries/users/user";
import { getTwitchScopes, setTwitchScopesByUserId } from "@repo/supabase/queries/twitch/scopes";
import { lostTwitchFeatures } from "@repo/schemas/twitch-scopes";
import { validateTwitchToken } from "@repo/twitch-api";
import { track, trackLoginFailed } from "@/lib/tracking/track";
import { reportError } from "@repo/sentry";
import { safeNextPath } from "@repo/supabase/auth/safe-next-path";
import type { LoginFailure } from "@repo/posthog/server";
import type { User } from "@supabase/supabase-js";
import { twitchAuthorizationUrl } from "@/lib/twitch/twitch-authorize";
import { resolveBroadcasterId } from "@/lib/auth";
import { env } from "@/lib/env";
import { decodeSignupSource, SIGNUP_SOURCE_PARAM, signupSourceProps } from "@/lib/tracking/signup-attribution";

// How the database says no to a sign-in (20270226200000). An answer for the
// user, not something that broke.
const REFUSALS = ["second_twitch_account", "other_sign_in_method"] as const;

export async function GET(request: Request) {
  const requestUrl = new URL(request.url);
  const { searchParams } = requestUrl;
  const isLocalEnv = env.NODE_ENV === "development";

  // Use the configured base URL in production to prevent x-forwarded-host spoofing
  const origin = isLocalEnv
    ? requestUrl.origin
    : (env.NEXT_PUBLIC_BASE_URL ?? requestUrl.origin);

  const code = searchParams.get("code");
  // Sanitize next to a relative path only to prevent open redirect
  const next = safeNextPath(searchParams.get("next")) ?? "/dashboard";

  // Set when a signed-in user is granting more rights (authorizeTwitchFeature),
  // or when this callback sent them round again to keep what they had.
  const scopeUpgradeParam = searchParams.get("scope_upgrade");
  const scopeUpgrade = scopeUpgradeParam && /^[a-z_]{1,32}(,[a-z_]{1,32}){0,30}$/.test(scopeUpgradeParam) ? scopeUpgradeParam : null;

  const oauthError = searchParams.get("error");
  const oauthErrorCode = searchParams.get("error_code");
  const oauthErrorDescription = searchParams.get("error_description");
  const refusal = oauthError ? REFUSALS.find((reason) => reason === oauthErrorDescription) : undefined;

  // Supabase Auth refuses a banned account with the same error as a no at Twitch.
  const banned = oauthError === "access_denied" && oauthErrorCode === "user_banned";

  // A signed-in user granting more rights comes back here too. Neither that nor
  // its failure is a sign-in; "restore" is the second leg of one.
  const isSignIn = !scopeUpgrade || scopeUpgrade === "restore";

  const errorRedirect = (reason: LoginFailure | "missing_code") =>
    NextResponse.redirect(`${origin}/auth/auth-code-error?provider=twitch&reason=${reason}`);
  const failed = async (reason: LoginFailure, user?: User) => {
    if (isSignIn) await trackLoginFailed(reason, user);
    return errorRedirect(reason);
  };
  // For a sign-in that worked at Supabase but not with this account's channel.
  const signOutAndFail = async (reason: LoginFailure, user: User) => {
    const error = await signOutBrowser();
    if (error) reportError(error, "auth/callback/twitch: sign out", { userId: user.id });
    return failed(reason, user);
  };

  // access_denied is the user saying no at Twitch; anything else is Twitch or
  // GoTrue failing the sign-in.
  if (oauthError && oauthError !== "access_denied" && !refusal) {
    reportError(new Error(`OAuth provider returned ${oauthError}`), "auth/callback/twitch: provider error", {
      error_code: oauthErrorCode,
      error_description: oauthErrorDescription,
    });
  }

  if (code) {
    const supabase = await createClient();
    const { error, data } = await supabase.auth.exchangeCodeForSession(code);

    if (error || !data) {
      reportError(error ?? new Error("exchangeCodeForSession returned no data"), "auth/callback/twitch: code exchange", {
        status: error?.status,
        code: error?.code,
      });
      return failed("exchange_failed");
    }

    if (
      !data.session?.provider_token ||
      !data.session?.provider_refresh_token
    ) {
      reportError(new Error("Session has no Twitch provider tokens"), "auth/callback/twitch: missing tokens", {
        hasProviderToken: !!data.session?.provider_token,
        hasProviderRefreshToken: !!data.session?.provider_refresh_token,
        userId: data.session?.user?.id,
      });
      return failed("missing_tokens", data.session?.user);
    }

    // An account keeps the channel it signed up with. One from before
    // 20270226200000 can hold a second Twitch identity, and a sign-in with that
    // one brings the token of another channel. Only a sign-in with the account's
    // own channel goes on from here.
    let broadcasterId: string | null;
    let tokenOwnerId: string | null;
    // Twitch issues exactly the scopes of this authorization. The dashboard
    // reads them to decide whether a feature still has to ask for its scopes.
    let grantedScopes: string[];
    try {
      broadcasterId = await resolveBroadcasterId(supabase, data.session.user);
      if (!broadcasterId) {
        reportError(new Error("Account has no channel"), "auth/callback/twitch: no channel", { userId: data.session.user.id });
        return await signOutAndFail("no_channel", data.session.user);
      }
      const token = await validateTwitchToken(data.session.provider_token);
      tokenOwnerId = token.user_id;
      grantedScopes = token.scopes;
    } catch (checkErr) {
      reportError(checkErr, "auth/callback/twitch: channel check", { userId: data.session.user.id });
      return failed("channel_check_failed", data.session.user);
    }
    if (tokenOwnerId !== broadcasterId) {
      console.warn("[twitch callback] sign-in with another channel than the account's, token not saved");
      return signOutAndFail("other_channel", data.session.user);
    }

    // The token this one replaces, read before it is overwritten: a plain
    // sign-in asks for base only, and anything it dropped is put back below.
    // Without knowing what it held, the new token stays unsaved.
    let scopesBefore: string[] | null;
    try {
      scopesBefore = scopeUpgrade ? null : await getTwitchScopes(supabase);
    } catch (readErr) {
      reportError(readErr, "auth/callback/twitch: read scopes", { userId: data.session.user.id });
      return errorRedirect("token_save_failed");
    }

    // Encrypt tokens before storing
    const encryptedAccessToken = encryptToken(data.session.provider_token);
    const encryptedRefreshToken = encryptToken(
      data.session.provider_refresh_token,
    );

    // Service role: browser roles have no access to the token columns. The
    // user id comes from the session this request just exchanged.
    const { error: err } = await updateTwitchTokens(
      supabaseAdmin,
      data.session.user.id,
      {
        access_token_ciphertext: encryptedAccessToken.ciphertext,
        access_token_iv: encryptedAccessToken.iv,
        access_token_tag: encryptedAccessToken.authTag,
        refresh_token_ciphertext: encryptedRefreshToken.ciphertext,
        refresh_token_iv: encryptedRefreshToken.iv,
        refresh_token_tag: encryptedRefreshToken.authTag,
      },
    );

    if (err) {
      reportError(err, "auth/callback/twitch: save tokens", { userId: data.session.user.id });
      return failed("token_save_failed", data.session.user);
    }

    // Best-effort: the hourly sweep in rest-api fills it in if this fails.
    const { error: scopeErr } = await setTwitchScopesByUserId(supabaseAdmin, data.session.user.id, grantedScopes);
    if (scopeErr) reportError(scopeErr, "auth/callback/twitch: scope sync failed");

    /*
     * A plain sign-in asks for base only, and Twitch replaces the token with
     * exactly that, which would quietly take back a granted stream key or
     * alert permission. Go round once more for them: Twitch approves scopes
     * the user granted before without a consent screen. `scope_upgrade` on
     * the way back stops this from looping.
     */
    if (!scopeUpgrade && lostTwitchFeatures(scopesBefore, grantedScopes).length > 0) {
      try {
        const url = await twitchAuthorizationUrl(supabase, {
          requested: ["base"],
          next,
          origin,
          granted: scopesBefore,
          reason: "restore",
        });
        if (url) return NextResponse.redirect(url);
      } catch (restoreErr) {
        // Not fatal: the user is signed in, the feature asks again when used.
        reportError(restoreErr, "auth/callback/twitch: restoring scopes failed");
      }
    }

    await checkEventSubscriptions(broadcasterId, grantedScopes);
    if (!error) {
      // The other side of `login_clicked`: without this the OAuth funnel has a
      // click and then silence, and drop-off at Twitch is invisible.
      // `is_new_user` is what makes this a signup count: the event fires on
      // every login, and the client-side onboarding events only exist for
      // visitors who accepted analytics. Supabase creates the auth user during
      // this same exchange, so a minute-old account is a first login.
      //
      // A signed-in user granting extra Twitch rights (authorizeTwitchFeature)
      // comes back through this same callback. That is not a login, and
      // counting it as one inflated the number.
      if (!isSignIn) {
        for (const feature of scopeUpgrade.split(",")) await track("twitch_scope_granted", { feature }, data.session.user);
      } else {
        const createdAt = Date.parse(data.session.user.created_at);
        const isNewUser = Number.isFinite(createdAt) && Date.now() - createdAt < 60_000;
        // First touch, for sign-ups only: a returning login says nothing new
        // about how someone found us.
        const source = isNewUser ? decodeSignupSource(searchParams.get(SIGNUP_SOURCE_PARAM)) : null;
        await track(
          "login_completed",
          {
            destination: next.includes("onboarding") ? "onboarding" : "dashboard",
            is_new_user: isNewUser,
            ...(source ? signupSourceProps(source) : {}),
          },
          data.session.user,
          // Sign-up (and with it the Twitch connection, which is the sign-in)
          // is an account milestone. Every login refreshes the email, so an
          // address changed on Twitch reaches PostHog and accounts from before
          // this change get a profile the next time they sign in.
          { profile: "update" },
        );
      }
      return NextResponse.redirect(`${origin}${next}`);
    }
  }

  // Saying no to more rights is not a failed sign-in: the user is still signed
  // in with the token they had, so send them back to where they asked.
  if (oauthError === "access_denied" && !banned && scopeUpgrade) {
    const back = new URL(next, origin);
    back.searchParams.set("twitch_scope", "declined");
    return NextResponse.redirect(back.toString());
  }

  if (banned) return failed("account_banned");

  if (oauthError) {
    return failed(refusal ?? (oauthError === "access_denied" ? "access_denied" : "provider_error"));
  }

  // Crawlers and stale bookmarks land here without a code, so it isn't counted
  // as a failed sign-in.
  console.warn("[twitch callback] no code and no error param on request");

  // return the user to an error page with instructions
  return errorRedirect("missing_code");
}
