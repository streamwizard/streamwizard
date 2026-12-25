import { env } from "@/lib/env";

/** The public site's host ("example.com"), to recognise full addresses to our own posts. Null when NEXT_PUBLIC_BASE_URL isn't set. */
export function siteHost(): string | null {
  return env.NEXT_PUBLIC_BASE_URL ? new URL(env.NEXT_PUBLIC_BASE_URL).host : null;
}
