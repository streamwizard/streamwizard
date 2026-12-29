"use server";

import { QUEUE_CHANGED, QUEUE_TURN } from "@repo/commands/messages";
import { openViewerQueue } from "@repo/commands/queue";
import { reportError } from "@repo/sentry";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { emptyQueue, leaveQueue, moveToTop, type QueueSettings, saveQueueSettings, setQueueOpen, takeNext } from "@repo/supabase/queries/commands/viewer-queue";
import { pushToUser } from "@repo/ws-client";
import { revalidatePath } from "next/cache";
import { ActionError, toActionError, zodErrorMessage } from "@/lib/action-error";
import { type AuthContext, tryAuthContext } from "@/lib/auth";
import { env } from "@/lib/env";
import { SIGNED_OUT } from "@/lib/workflows/new-workflow";
import { queueRoundSchema, queueSettingsSchema, queueViewerSchema } from "@/schemas/queue";
import { notifyCommandsChanged } from "@/server/commands/notify";
import { loadQueuePage, type QueuePageData } from "@/server/commands/queue";

/**
 * The viewer queue of the Queue tab. The database lets the streamer change how
 * it works, but not who is in it: that goes with the service role, always for
 * the one who is signed in.
 */

type Result = { success: boolean; error: string | null };

/** What is saved is saved: the engine looks every minute, and another tab when they come back to it. */
async function tell(type: string, userId: string): Promise<void> {
  await pushToUser(type, { wsServerUrl: env.WS_SERVER_URL })(userId, {}).catch((error) => reportError(error, "queue.notify", { userId }));
}

async function change(tag: string, failed: string, work: (ctx: AuthContext) => Promise<void>): Promise<Result> {
  const ctx = await tryAuthContext();
  if (!ctx) return { success: false, error: SIGNED_OUT };
  try {
    await work(ctx);
    await tell(QUEUE_CHANGED, ctx.user.id);
    return { success: true, error: null };
  } catch (error) {
    return { success: false, error: toActionError(error, tag, failed) };
  } finally {
    // Also when it went wrong: chat may have changed it in the meantime.
    revalidatePath("/dashboard/commands/queue");
  }
}

/** The queue as it is now, for a page that is open. Null when it can't be read: a second try is enough for a connection that dropped. */
export async function readQueueNow(): Promise<QueuePageData | null> {
  const ctx = await tryAuthContext();
  if (!ctx) return null;
  try {
    return await loadQueuePage(ctx).catch(() => loadQueuePage(ctx));
  } catch (error) {
    reportError(error, "queue.read", { userId: ctx.user.id });
    return null;
  }
}

/** Somebody who is in it. Throws when the id can't be one. */
function viewerOf(twitchUserId: string): string {
  const parsed = queueViewerSchema.safeParse(twitchUserId);
  if (!parsed.success) throw new ActionError("They're not in the queue any more.");
  return parsed.data;
}

export async function openQueue(open: boolean): Promise<Result> {
  return change("queue.open", `Couldn't ${open ? "open" : "close"} the queue. Try again in a minute.`, async ({ supabase, user }) => {
    await (open === true ? openViewerQueue(supabase, user.id, notifyCommandsChanged) : setQueueOpen(supabase, user.id, false));
  });
}

/** `round`: the one on their screen, so a double press takes one group. */
export async function nextInQueue(round: number): Promise<Result> {
  return change("queue.next", "Couldn't take the next ones. Try again in a minute.", async ({ user }) => {
    const parsed = queueRoundSchema.safeParse(round);
    if (!parsed.success) throw new ActionError("Refresh the page and try again.");
    const taken = await takeNext(supabaseAdmin, user.id, { afterRound: parsed.data });
    if (taken.length > 0) await tell(QUEUE_TURN, user.id);
  });
}

export async function moveUpInQueue(twitchUserId: string): Promise<Result> {
  return change("queue.move", "Couldn't move them. Try again in a minute.", async ({ user }) => {
    await moveToTop(supabaseAdmin, user.id, viewerOf(twitchUserId));
  });
}

export async function takeOutOfQueue(twitchUserId: string): Promise<Result> {
  return change("queue.take-out", "Couldn't take them out. Try again in a minute.", async ({ user }) => {
    await leaveQueue(supabaseAdmin, user.id, viewerOf(twitchUserId));
  });
}

export async function emptyWholeQueue(): Promise<Result> {
  return change("queue.empty", "Couldn't empty the queue. Try again in a minute.", async ({ user }) => {
    await emptyQueue(supabaseAdmin, user.id);
  });
}

export async function saveQueue(settings: QueueSettings): Promise<Result> {
  return change("queue.save", "Couldn't save that. Try again in a minute.", async ({ supabase, user }) => {
    const parsed = queueSettingsSchema.safeParse(settings);
    if (!parsed.success) throw new ActionError(zodErrorMessage(parsed.error, "Check the settings."));
    await saveQueueSettings(supabase, user.id, parsed.data);
  });
}
