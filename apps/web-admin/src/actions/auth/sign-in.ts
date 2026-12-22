"use server";

import { redirect } from "next/navigation";
import { cookies, headers } from "next/headers";
import { reportError } from "@repo/sentry";
import { createClient } from "@repo/supabase/next/server";
import { adminReturnPath, RETURN_COOKIE, withReturnPath } from "@/lib/auth/return-path";

// Takes the login form, whose only field is the page to come back to.
// redirect() is how this action answers: Next turns its NEXT_REDIRECT throw
// into a navigation, so it is the one throw allowed here.

export async function signInWithTwitch(form: FormData) {
  let url: string | null = null;
  const returnPath = form instanceof FormData ? adminReturnPath(form.get("next")) : null;
  try {
    const supabase = await createClient();
    const headerStore = await headers();
    const origin = headerStore.get("origin") ?? "http://localhost:3003";

    const { data, error } = await supabase.auth.signInWithOAuth({
      provider: "twitch",
      options: { redirectTo: `${origin}/auth/callback` },
    });
    if (!error) url = data.url;

    const cookieStore = await cookies();
    const { name, options } = RETURN_COOKIE;
    if (returnPath) cookieStore.set(name, returnPath, { ...options, secure: origin.startsWith("https:") });
    // Or this sign-in would land on the page of an earlier, abandoned one.
    else cookieStore.delete({ name, path: options.path });
  } catch (error) {
    reportError(error, "auth.sign-in");
  }

  redirect(url ?? withReturnPath("/login?error=oauth_failed", returnPath));
}
