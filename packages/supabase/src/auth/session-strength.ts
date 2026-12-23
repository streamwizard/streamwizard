import type { Factor, JwtPayload, User } from "@supabase/supabase-js";

// Re-exported so apps that only depend on @repo/supabase can type their gates
// without adding a direct @supabase/supabase-js dependency.
export type { Factor, JwtPayload, User };

/**
 * How long an authenticator code keeps a session strong. After that the admin
 * enters a new code on /auth/verify; they stay signed in.
 *
 * The SQL twin public.is_strong_admin() has the same number as an interval;
 * session-strength.test.ts fails when the two differ.
 */
export const STRONG_SESSION_MAX_AGE_MS = 12 * 60 * 60_000;

/**
 * When this session last passed a TOTP challenge, in ms since the epoch, or
 * null when its token doesn't say. Supabase Auth lists every sign-in method of
 * the session in `amr` as `{ method, timestamp }` (seconds), and moves the
 * `totp` entry's timestamp forward each time a code is verified. A token
 * refresh leaves it alone.
 */
function lastTotpAt(amr: JwtPayload["amr"]): number | null {
  if (!Array.isArray(amr)) return null;
  let latest: number | null = null;
  for (const entry of amr) {
    if (typeof entry !== "object" || entry === null || entry.method !== "totp") continue;
    const seconds: unknown = entry.timestamp;
    if (typeof seconds !== "number" || !Number.isFinite(seconds)) continue;
    if (latest === null || seconds > latest) latest = seconds;
  }
  return latest === null ? null : latest * 1000;
}

/**
 * A "strong" session is one that proves more than a single OAuth redirect:
 * the user completed a TOTP challenge after signing in, so the session is
 * `aal2`, and did so less than STRONG_SESSION_MAX_AGE_MS ago. A token that
 * doesn't say when the code was entered is not strong.
 *
 * Passkey sign-in used to count too, but passkeys are a Supabase beta and
 * GoTrue lets any signed-in session register one, so a stolen Twitch session
 * could add its own and pass this check (SW-483). TOTP is a real MFA factor:
 * once an admin has one verified, GoTrue refuses to enrol another factor
 * without aal2.
 *
 * web-admin requires a strong session before rendering anything or running a
 * server action; see apps/web-admin/src/lib/auth/admin-session.ts. The SQL twin is
 * public.is_strong_admin().
 */
export function isStrongSession(
  claims: Pick<JwtPayload, "aal" | "amr"> | null | undefined,
  now: number = Date.now(),
): boolean {
  if (claims?.aal !== "aal2") return false;
  const verifiedAt = lastTotpAt(claims.amr);
  return verifiedAt !== null && now - verifiedAt < STRONG_SESSION_MAX_AGE_MS;
}

export function verifiedTotpFactors(user: Pick<User, "factors"> | null | undefined): Factor[] {
  return (user?.factors ?? []).filter((f) => f.factor_type === "totp" && f.status === "verified");
}

export function hasVerifiedTotp(user: Pick<User, "factors"> | null | undefined): boolean {
  return verifiedTotpFactors(user).length > 0;
}
