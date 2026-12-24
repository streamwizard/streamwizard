import type { AuthError } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { isSessionCookie } from "../auth/session-cookies";
import { createClient } from "./server";

/**
 * Ends every session of the account: this browser, other browsers and the
 * phone app. Returns Auth's error when that failed. This browser is then still
 * signed in too, so the caller can let the user try again. For server actions
 * and route handlers only, which can write cookies.
 */
export async function endAllSessions(): Promise<AuthError | null> {
  const supabase = await createClient();
  const { error } = await supabase.auth.signOut({ scope: "global" });
  return error;
}

/**
 * Signs this browser out, whatever Supabase Auth answers. Only this browser:
 * the default scope ends every session of the account, so a phone that is live
 * could no longer renew its own. `auth.signOut()`
 * keeps the session cookies when Auth fails or can't be reached, so they are
 * removed here. Returns that error for the caller to report: the session then
 * still exists at Supabase, but no longer in this browser. For server actions
 * and route handlers only, which can write cookies.
 */
export async function signOutBrowser(): Promise<AuthError | null> {
  const supabase = await createClient();
  const { error } = await supabase.auth.signOut({ scope: "local" });
  if (!error) return null;

  const cookieStore = await cookies();
  for (const { name } of cookieStore.getAll()) {
    if (isSessionCookie(name)) cookieStore.delete(name);
  }
  return error;
}
