"use server";

import { redirect, RedirectType } from "next/navigation";
import { confirmViewerDisconnect, saveViewerChoice } from "@/server/discord/viewer-link/viewer-link";

// Viewers have no StreamWizard account, so these don't ask for a session. They
// act on what Discord just said about this browser (step.ts), and nothing else.
// The page they leave can't be used twice, so it goes out of the history.

/** Connects the Twitch account somebody picked. */
export async function saveViewerLink(form: FormData): Promise<void> {
  redirect(await saveViewerChoice(form.get("twitchUserId")), RedirectType.replace);
}

/** Disconnects it again: the account the page named. */
export async function removeViewerLink(form: FormData): Promise<void> {
  redirect(await confirmViewerDisconnect(form.get("twitchUserId")), RedirectType.replace);
}
