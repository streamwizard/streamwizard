import { redirect } from "next/navigation";
import { reportError } from "@repo/sentry";
import { createReportThrottle } from "@repo/sentry/throttle";
import { createClient } from "@repo/supabase/next/server";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { getAdminRoleId } from "@repo/supabase/queries/auth/roles";
import { isAuthOutage } from "@repo/supabase/auth/auth-outage";
import {
  isStrongSession,
  verifiedTotpFactors,
  type Factor,
  type JwtPayload,
  type User,
} from "@repo/supabase/auth/session-strength";

// Fails on every request for as long as an outage lasts.
const shouldReport = createReportThrottle({ intervalMs: 60 * 60_000 });

export type AdminSession = {
  userId: string;
  email: string;
  user: User;
  claims: JwtPayload;
  /** Verified TOTP factors (Supabase allows at most one). */
  totpFactors: Factor[];
  /** `aal2`, and the TOTP code was entered recently (isStrongSession). */
  strong: boolean;
};

/** Signed out, not an admin, or no way to tell because Supabase didn't answer. */
type InventoryRedirect = "/login?error=signin_required" | "/login?error=auth_unavailable" | "/no-access";

export type AdminSessionRedirect = InventoryRedirect | "/auth/verify" | "/auth/setup";

export type AdminSessionResult =
  | { session: AdminSession; redirect: null }
  | { session: null; redirect: AdminSessionRedirect };

/**
 * The one place that decides whether a request may act as an admin.
 *
 * 1. Signed in, and `user_roles` says `admin` (service-role lookup).
 * 2. The session is strong: the admin completed a TOTP challenge after the
 *    Twitch redirect (`aal2`), less than STRONG_SESSION_MAX_AGE_MS ago. Twitch
 *    alone is one factor and is not enough.
 *
 * When (2) fails the caller is told where to send the user: `/auth/verify`
 * if they already have a TOTP factor to prove (also when the last code is
 * too old: a new one renews the session), `/auth/setup` if they have none.
 * Layouts redirect; server actions throw (see assert-admin.ts).
 */
// "Auth session missing!" is a logged-out visit, not a failure; logging it as a
// warning sent every visit to the login page to Sentry Logs.
function isMissingSession(error: { name?: string }): boolean {
  return error.name === "AuthSessionMissingError";
}

function loginRedirect(error: { name?: string; status?: number } | null): InventoryRedirect {
  return isAuthOutage(error) ? "/login?error=auth_unavailable" : "/login?error=signin_required";
}

export async function getAdminSession(): Promise<AdminSessionResult> {
  const inventory = await loadAdminInventory();
  if (inventory.redirect) return inventory;

  const { session } = inventory;
  if (!session.strong) {
    return { session: null, redirect: session.totpFactors.length > 0 ? "/auth/verify" : "/auth/setup" };
  }
  return { session, redirect: null };
}

/** Layout-side gate: redirects instead of returning the failure branch. */
export async function requireAdminSession(): Promise<AdminSession> {
  const result = await getAdminSession();
  if (result.redirect) redirect(result.redirect);
  return result.session;
}

/**
 * For the pages that *serve* the weak-session states (/auth/verify,
 * /auth/setup): they need the admin's factor inventory even when the session
 * is not strong yet. Still refuses non-admins and signed-out users.
 */
export async function getAdminInventory(): Promise<
  { session: AdminSession; redirect: null } | { session: null; redirect: InventoryRedirect }
> {
  return loadAdminInventory();
}

async function loadAdminInventory(): Promise<
  { session: AdminSession; redirect: null } | { session: null; redirect: InventoryRedirect }
> {
  const supabase = await createClient();
  const { data: claimsData, error: claimsError } = await supabase.auth.getClaims();
  const claims = claimsData?.claims;
  if (claimsError || !claims) {
    // A missing session is normal for a first visit, but a real error (bad or
    // expired token, misconfigured client) deserves a paper trail.
    if (claimsError && !isMissingSession(claimsError)) {
      console.warn("[web-admin] getClaims failed at admin gate:", claimsError.message);
    }
    return { session: null, redirect: loginRedirect(claimsError) };
  }

  // getUser() is what carries `factors`; getClaims() is what carries aal.
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError || !userData.user) {
    if (userError && !isMissingSession(userError)) {
      console.warn("[web-admin] getUser failed at admin gate:", userError.message);
    }
    return { session: null, redirect: loginRedirect(userError) };
  }
  const user = userData.user;

  try {
    if (!(await getAdminRoleId(supabaseAdmin, user.id))) return { session: null, redirect: "/no-access" };
  } catch (error) {
    if (shouldReport("role")) reportError(error, "admin-session.role-lookup");
    return { session: null, redirect: "/login?error=auth_unavailable" };
  }

  return {
    session: {
      userId: user.id,
      email: user.email ?? "",
      user,
      claims,
      totpFactors: verifiedTotpFactors(user),
      strong: isStrongSession(claims),
    },
    redirect: null,
  };
}
