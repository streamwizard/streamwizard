/**
 * Whether a cookie holds (part of) a Supabase session. `@supabase/ssr` writes
 * `sb-<project-ref>-auth-token`, split into `.0`/`.1` chunks when the session
 * outgrows the 4KB cookie limit.
 */
export function isSessionCookie(name: string): boolean {
  return /^sb-.+-auth-token(\.\d+)?$/.test(name);
}
