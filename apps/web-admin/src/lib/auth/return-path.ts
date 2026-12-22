import { safeNextPath } from "@repo/supabase/auth/safe-next-path";
import { z } from "zod";
import { isPublicPath } from "@/lib/auth/public-paths";

// Where an admin was when their sign-in ran out. It travels as ?next= to the
// login page, in a cookie through Twitch, and as ?next= again through the
// authenticator step. Every stop reads it with adminReturnPath.

/**
 * Carries the path through Twitch. Not a query parameter on the callback URL:
 * Supabase compares that URL with its allow list, query included, and a
 * mismatch breaks the sign-in.
 */
export const RETURN_COOKIE = {
  name: "admin-return-to",
  options: { path: "/auth/callback", httpOnly: true, sameSite: "lax", maxAge: 10 * 60 },
} as const;

const nextSchema = z.string().max(2000);

/**
 * `next` when it is a page of the admin itself, and null for anything else:
 * another site, or a page of the sign-in flow, which would send the admin in
 * circles.
 */
export function adminReturnPath(next: unknown): string | null {
  const path = safeNextPath(nextSchema.safeParse(next).data);
  if (!path) return null;
  const pathname = resolvedPathname(path);
  if (pathname === null || isPublicPath(pathname)) return null;
  return path;
}

/** The pathname a server ends up with: escapes decoded, "." and ".." followed. Null when that is no plain path. */
function resolvedPathname(path: string): string | null {
  try {
    const decoded = safeNextPath(decodeURIComponent(new URL(path, "https://self.invalid").pathname));
    return decoded && new URL(decoded, "https://self.invalid").pathname;
  } catch {
    return null;
  }
}

/** `to` with the return path attached. /no-access gets none: signing in again doesn't change the answer. */
export function withReturnPath(to: string, path: string | null): string {
  if (!path || to === "/no-access") return to;
  return `${to}${to.includes("?") ? "&" : "?"}${new URLSearchParams({ next: path })}`;
}
