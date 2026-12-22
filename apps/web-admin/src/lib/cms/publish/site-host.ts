import { env } from "@/lib/env";

/** The public site's host ("example.com"), to recognise full addresses to our own posts. Null when CMS_SITE_URL isn't set. */
export function siteHost(): string | null {
  return env.CMS_SITE_URL ? new URL(env.CMS_SITE_URL).host : null;
}
