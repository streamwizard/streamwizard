import "server-only";

import { getViewerQueue, listPlayers, listWaiting, type ViewerQueue, type WaitingViewer } from "@repo/supabase/queries/commands/viewer-queue";
import type { AuthContext } from "@/lib/auth";
import { TAB_COMMANDS } from "@/lib/commands/ready-made";
import { type CommandItem, loadReadyMade } from "./load";

export type QueuePageData = {
  queue: ViewerQueue;
  waiting: WaitingViewer[];
  playing: Awaited<ReturnType<typeof listPlayers>>;
  /** What chat types for the queue, for their switches. */
  commands: CommandItem[];
};

export async function loadQueuePage(ctx: AuthContext): Promise<QueuePageData> {
  const [queue, waiting, commands] = await Promise.all([
    getViewerQueue(ctx.supabase, ctx.user.id),
    listWaiting(ctx.supabase, ctx.user.id),
    loadReadyMade(ctx, TAB_COMMANDS.Queue),
  ]);
  return { queue, waiting, playing: queue.round === 0 ? [] : await listPlayers(ctx.supabase, ctx.user.id, queue.round), commands };
}
