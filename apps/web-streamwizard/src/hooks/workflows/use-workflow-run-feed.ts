"use client";

import { supabase } from "@repo/supabase/next/client";
import { subscribeToWsRoomWith } from "@repo/ui/overlay";
import { WORKFLOW_MESSAGE_TYPES, type WorkflowRunMessage, WorkflowRunMessageSchema } from "@repo/workflows/messages";
import { useEffect, useEffectEvent, useMemo } from "react";
import { env } from "@/lib/env";
import { useSession } from "@/providers/session-provider";

const CHANNELS = [WORKFLOW_MESSAGE_TYPES.run];

/**
 * Live step results for one workflow, from the engine through ws-server, for
 * every run: the builder lights up each card as Try it runs, and the open
 * history refreshes as any run starts, moves on and ends.
 */
export function useWorkflowRunFeed(workflowId: string, onMessage: (message: WorkflowRunMessage) => void): void {
  const user = useSession();
  // An effect event, so a new callback doesn't join the room again.
  const tell = useEffectEvent(onMessage);

  const room = useMemo(
    () => ({
      // Its own key: rooms that share a key share the first subscriber's channel filter.
      roomKey: `workflow-runs:${user.id}`,
      wsUrl: env.NEXT_PUBLIC_WS_SERVER_URL,
      channels: CHANNELS,
      getToken: async () => {
        const { data } = await supabase.auth.getSession();
        return data.session?.access_token ?? "";
      },
    }),
    [user.id],
  );

  useEffect(() => {
    return subscribeToWsRoomWith(room, (frame) => {
      const { type, payload } = (frame ?? {}) as { type?: unknown; payload?: unknown };
      if (type !== WORKFLOW_MESSAGE_TYPES.run) return;
      const parsed = WorkflowRunMessageSchema.safeParse(payload);
      if (parsed.success && parsed.data.workflowId === workflowId) tell(parsed.data);
    });
  }, [room, workflowId]);
}
