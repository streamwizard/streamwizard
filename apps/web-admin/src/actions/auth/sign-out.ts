"use server";

import { redirect } from "next/navigation";
import { reportError } from "@repo/sentry";
import { signOutBrowser } from "@repo/supabase/next/sign-out";

export async function signOut() {
  try {
    const error = await signOutBrowser();
    if (error) reportError(error, "auth.sign-out");
  } catch (error) {
    // The login page is still the right place to land: the proxy refuses a
    // session it can't verify.
    reportError(error, "auth.sign-out");
  }
  redirect("/login");
}
