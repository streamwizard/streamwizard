import { isSessionCookie } from "@repo/supabase/auth/session-cookies";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { reportError } from "@repo/sentry";
import { createReportThrottle, errorFingerprint } from "@repo/sentry/throttle";
import { isAuthOutage } from "@repo/supabase/auth/auth-outage";
import { createClient } from "@repo/supabase/next/server";
import { getTwitchUserIdByUserId } from "@repo/supabase/queries/users/user";
import { cookies } from "next/headers";
import { redirect, unstable_rethrow } from "next/navigation";

// An outage fails every call for as long as it lasts.
const shouldReport = createReportThrottle({ intervalMs: 60 * 60_000 });

/** Signed out, or no Twitch link: a normal answer, unlike a check that failed. */
class NoAuthContextError extends Error {
  override name = "NoAuthContextError";
}

/**
 * The caller's Twitch channel: the id on their own integrations_twitch row.
 *
 * That row is the one place a channel belongs to an account. The database's
 * channel policies check it (user_owns_channel), so the app and the database
 * always mean the same channel, also for service-role work like the data
 * export. The sign-in triggers write the row from Twitch's own data, and the
 * user can't change its id columns.
 *
 * Never take the id from the session's user object. user_metadata is writable
 * by the signed-in user (supabase.auth.updateUser / PUT /auth/v1/user), and an
 * account can hold a Twitch identity that is not its channel. A failed read of
 * the row throws.
 */
export async function resolveBroadcasterId(supabase: SupabaseClient, user: Pick<User, "id">): Promise<string | null> {
  return getTwitchUserIdByUserId(supabase, user.id);
}

/** The signed-in user. Throws when signed out, and when Supabase Auth didn't answer. */
async function requireUser(supabase: SupabaseClient): Promise<User> {
  const { data, error } = await supabase.auth.getUser();
  if (isAuthOutage(error)) throw error;
  if (error || !data.user) throw new NoAuthContextError("Unauthenticated");
  return data.user;
}

export async function getAuthContext() {
  const supabase = await createClient();
  const user = await requireUser(supabase);
  const broadcasterId = await resolveBroadcasterId(supabase, user);
  if (!broadcasterId) throw new NoAuthContextError("No Twitch account linked");
  return { supabase, user, broadcasterId };
}

export type AuthContext = Awaited<ReturnType<typeof getAuthContext>>;

/** Reports a check that failed. Signed out, or no Twitch link, is a normal answer. */
function reportFailedCheck(error: unknown): void {
  if (!(error instanceof NoAuthContextError) && shouldReport(errorFingerprint(error))) {
    reportError(error, "auth.context");
  }
}

async function orNull<T>(check: () => Promise<T>): Promise<T | null> {
  try {
    return await check();
  } catch (error) {
    // Next's own signals, such as cookies() marking a page as dynamic.
    unstable_rethrow(error);
    reportFailedCheck(error);
    return null;
  }
}

/**
 * getAuthContext without the throw. Server actions return an error shape rather
 * than raising, so they'd all wrap the call in the same try/catch otherwise.
 * Null for a failed check too: the action refuses either way, and the failure
 * is reported here.
 */
export async function tryAuthContext(): Promise<AuthContext | null> {
  return orNull(getAuthContext);
}

/**
 * The signed-in user, also when their account has no Twitch link. Only for
 * actions on the account itself, such as finishing a deletion that stopped
 * after the link was gone. Null when signed out or when the check failed.
 */
export async function tryUser(): Promise<User | null> {
  return orNull(async () => requireUser(await createClient()));
}

/**
 * getAuthContext for a page: signed out, or no Twitch link, goes to /login. A
 * check that failed throws, so it's the error screen and not the login page.
 */
export async function getPageAuthContext(): Promise<AuthContext> {
  try {
    return await getAuthContext();
  } catch (error) {
    if (error instanceof NoAuthContextError) redirect("/login");
    throw error;
  }
}

/**
 * getAuthContext for a server action that ends on another page: signed out, or
 * no Twitch link, goes to /login. A check that failed goes to the error page,
 * because the user may well be signed in. Any other action answers with an
 * error of its own, see tryAuthContext.
 */
export async function getAuthContextOrRedirect(): Promise<AuthContext> {
  try {
    return await getPageAuthContext();
  } catch (error) {
    unstable_rethrow(error);
    reportFailedCheck(error);
    redirect("/error");
  }
}

/**
 * Whether the visitor *looks* signed in, judged only by the presence of the
 * Supabase session cookie.
 *
 * This is a label hint for public chrome, not an authorization check. It never
 * touches the network: `supabase.auth.getUser()` would fire GET /auth/v1/user
 * on every signed-in page view, and it would be answering a question the proxy
 * (packages/supabase/src/next/proxy.ts) already answers with getClaims() on the
 * same request. The gates that actually matter are that proxy's
 * PROTECTED_PREFIXES redirect and the (protected) layout.
 *
 * Worst case a cookie outlives its session and someone is offered "Dashboard"
 * when they are really signed out. They click, the proxy sends them to /login,
 * and the cookie is gone by the next render.
 */
export async function hasSessionCookie(): Promise<boolean> {
  const cookieStore = await cookies();
  return cookieStore.getAll().some((cookie) => isSessionCookie(cookie.name));
}
