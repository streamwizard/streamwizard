import { NextResponse } from "next/server";

import { createClient } from "@repo/supabase/next/server";
import { isAuthOutage } from "@repo/supabase/auth/auth-outage";
import { reportError } from "@repo/sentry";
import { env } from "@/lib/env";
import { discordConsentUrl } from "@/server/discord/link";

export async function GET(request: Request) {
  // Same origin handling as the callback routes: behind the proxy the
  // standalone server sees an internal Host (e.g. 0.0.0.0:3000), which both
  // breaks the redirects and makes Supabase reject redirectTo as not
  // allowlisted. Only trust the request origin in local dev.
  const requestUrl = new URL(request.url);
  const origin =
    env.NODE_ENV === "development"
      ? requestUrl.origin
      : (env.NEXT_PUBLIC_BASE_URL ?? requestUrl.origin);
  const supabase = await createClient();

  const { data: userData, error: userError } = await supabase.auth.getUser();
  // No answer from Supabase Auth isn't "signed out".
  if (isAuthOutage(userError)) {
    reportError(userError, "auth/link/discord: the session check failed");
    return NextResponse.redirect(`${origin}/error?code=discord_link`);
  }
  if (userError || !userData.user) {
    return NextResponse.redirect(`${origin}/login?next=${encodeURIComponent("/auth/link/discord")}`);
  }

  try {
    return NextResponse.redirect(await discordConsentUrl(supabase, userData.user.id, `${origin}/auth/callback/discord`));
  } catch (error) {
    reportError(error, "auth/link/discord: the link didn't start");
    return NextResponse.redirect(`${origin}/error?code=discord_link`);
  }
}
