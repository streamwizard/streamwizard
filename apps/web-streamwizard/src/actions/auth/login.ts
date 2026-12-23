"use server";

import { redirect } from "next/navigation";
import { headers } from "next/headers";

import { createClient } from "@repo/supabase/next/server";
import { twitchScopesFor } from "@repo/schemas/twitch-scopes";
import { reportAndRedirect } from "@/lib/report-redirect";
import { safeNextPath } from "@repo/supabase/auth/safe-next-path";
import { nextPathSchema, signupSourceSchema } from "@/schemas/auth";
import { encodeSignupSource, SIGNUP_SOURCE_PARAM } from "@/lib/tracking/signup-attribution";
import { trackLoginFailed } from "@/lib/tracking/track";

/**
 * Starts Twitch sign-in, so it runs before there is a session to check.
 * `source` is how the visitor found us (signup-source.ts); it rides along in
 * the callback URL so a new account's `login_completed` can say where it came
 * from. A source that doesn't parse is left out, never a reason to fail.
 */
export async function login(next?: string | null, source?: unknown) {
  const parsedNext = nextPathSchema.safeParse(next);
  const parsedSource = signupSourceSchema.safeParse(source);
  const supabase = await createClient();

  const headersList = await headers();
  const origin = headersList.get("origin");

  const safeNext = (parsedNext.success && safeNextPath(parsedNext.data)) || "/dashboard";

  // Already signed in: skip the round trip to Supabase and Twitch entirely.
  const { data: userData } = await supabase.auth.getUser();
  if (userData.user) redirect(safeNext);

  const callback = new URLSearchParams({ next: safeNext });
  if (parsedSource.success) callback.set(SIGNUP_SOURCE_PARAM, encodeSignupSource(parsedSource.data));

  const { error, data } = await supabase.auth.signInWithOAuth({
    provider: "twitch",
    options: {
      redirectTo: `${origin}/auth/callback/twitch?${callback.toString()}`,
      // Base scopes only. Feature scopes (the stream key for cloud OBS) are
      // asked for on the page that needs them, see actions/auth/authorize-twitch.ts.
      scopes: twitchScopesFor([]).join(" "),
    },
  });

  if (error) {
    await trackLoginFailed("not_started");
    reportAndRedirect(error, "/error?code=auth");
  }

  redirect(data.url);
}
