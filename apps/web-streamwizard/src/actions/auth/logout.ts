"use server";

import { reportError } from "@repo/sentry";
import { signOutBrowser } from "@repo/supabase/next/sign-out";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

export async function logout() {
  const error = await signOutBrowser();
  if (error) reportError(error, "auth.sign-out");

  revalidatePath("/", "layout");
  redirect("/");
}
