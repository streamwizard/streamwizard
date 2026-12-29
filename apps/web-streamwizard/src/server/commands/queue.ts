import "server-only";

import { QUEUE_COMMANDS } from "@repo/commands/queue";
import { getViewerQueue, listPlayers, listWaiting, type Player, type ViewerQueue, type WaitingViewer } from "@repo/supabase/queries/commands/viewer-queue";
import type { AuthContext } from "@/lib/auth";
import { type CommandItem, loadReadyMade } from "./load";

export type QueuePageData = {
  queue: ViewerQueue;
  waiting: WaitingViewer[];
  playing: (Player & { twitch_user_id: string })[];
  /** What chat types for the queue, for their switches. */
  commands: CommandItem[];
};

export async function loadQueuePage(ctx: AuthContext): Promise<QueuePageData> {
  const [queue, waiting, commands] = await Promise.all([
    getViewerQueue(ctx.supabase, ctx.user.id),
    listWaiting(ctx.supabase, ctx.user.id),
    loadReadyMade(ctx, ["next", "setqueue"], QUEUE_COMMANDS),
  ]);
  return { queue, waiting, playing: queue.round === 0 ? [] : await listPlayers(ctx.supabase, ctx.user.id, queue.round), commands };
}
