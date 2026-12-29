"use client";

import { QUEUE_CHANGED } from "@repo/commands/messages";
import { startTransition, useCallback, useState } from "react";
import { readQueueNow } from "@/actions/commands/queue";
import type { QueuePageData } from "@/server/commands/queue";
import { messageType, useLiveChanges } from "./use-live-changes";

const isAboutQueue = (data: string) => messageType(data) === QUEUE_CHANGED;

/**
 * The queue the page came with, kept up to date while it is open. When reading
 * it goes wrong the list stays as it was: somebody is live with this page.
 */
export function useLiveQueue(fromPage: QueuePageData): QueuePageData {
  // `over`: what the page had then. A page that was drawn again is newer than this.
  const [live, setLive] = useState<{ over: QueuePageData; now: QueuePageData } | null>(null);
  const ask = useCallback(async () => {
    const now = await readQueueNow();
    if (now) startTransition(() => setLive({ over: fromPage, now }));
  }, [fromPage]);
  useLiveChanges(QUEUE_CHANGED, isAboutQueue, ask);
  return live?.over === fromPage ? live.now : fromPage;
}
