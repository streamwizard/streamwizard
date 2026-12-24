"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { guidSchema } from "@repo/schemas/ids";
import { endAllSessions } from "@repo/supabase/next/sign-out";
import { getDiscordUserIdByUserId } from "@repo/supabase/queries/users/user";
import { reportActionError } from "@/lib/action-error";
import { tryAuthContext, tryUser } from "@/lib/auth";
import { revokeWsSockets } from "@/lib/overlays/ws-revoke";
import { toSignInMethods, type SignInMethod } from "@/lib/settings/sign-in-methods";
import { dropDiscordLink } from "@/server/discord/unlink";

const LOCKED_ERRORS: Record<NonNullable<SignInMethod["locked"]>, string> = {
  channel: "This is the Twitch account your channel belongs to, so it stays.",
  last: "This is the only way into your account, so it stays.",
};

/** Takes one sign-in method off the caller's own account. That account at the provider can no longer sign in. */
export async function removeSignInMethod(methodId: string): Promise<{ error: string | null }> {
  const ctx = await tryAuthContext();
  if (!ctx) return { error: "Unauthorized" };
  const { supabase, user, broadcasterId } = ctx;
  const id = guidSchema.safeParse(methodId);
  if (!id.success) return { error: "That sign-in method doesn't exist." };

  // Only their own: the list comes with the session's user, fresh from Supabase Auth.
  const identities = user.identities ?? [];
  const identity = identities.find((candidate) => candidate.identity_id === id.data);
  const locked = toSignInMethods(identities, broadcasterId).find((method) => method.id === id.data)?.locked;
  if (!identity) return { error: "That sign-in method is already gone. Reload the page." };
  if (locked) return { error: LOCKED_ERRORS[locked] };

  const { error } = await supabase.auth.unlinkIdentity(identity);
  if (error) {
    reportActionError(error, "sign-in-methods.remove");
    return { error: "Couldn't remove that sign-in method. Try again?" };
  }

  try {
    // The Discord account the server role and the dashboard's link belong to.
    if (identity.provider === "discord" && identity.id === (await getDiscordUserIdByUserId(supabase, user.id))) {
      await dropDiscordLink(supabase, user);
    }
  } catch (dropError) {
    reportActionError(dropError, "sign-in-methods.drop-discord-link");
    return { error: "It can't sign in any more, but your Discord is still linked. Disconnect it under Integrations." };
  } finally {
    revalidatePath("/dashboard/settings", "layout");
  }
  return { error: null };
}

/** Ends every session of the caller's account, this one included, and closes its live connections. */
export async function signOutEverywhere(): Promise<{ error: string | null }> {
  const user = await tryUser();
  if (!user) return { error: "Unauthorized" };

  const error = await endAllSessions();
  if (error) {
    reportActionError(error, "auth.sign-out-everywhere");
    return { error: "Couldn't sign you out everywhere. Everything is still signed in, so try again." };
  }
  await revokeWsSockets(user.id, "session");

  revalidatePath("/", "layout");
  redirect("/login");
}
