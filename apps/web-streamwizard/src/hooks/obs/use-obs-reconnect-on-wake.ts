"use client";

import { useCallback, useEffect } from "react";
import { askUntilKnown } from "@/hooks/obs/ask-until-known";
import { type TrackedState, lookUpInstance, trackedInstanceState } from "@/hooks/obs/instance-lookup";
import type { ObsStopReason } from "@/hooks/obs/use-obs-lifecycle-notifications";
import type { ContainerStatus } from "@/hooks/obs/use-obs-instance-session";

/**
 * Keeps a phone's OBS connection honest.
 *
 * Two problems, one answer. Phones kill the socket when the screen locks or the
 * network changes, and the connection hook deliberately doesn't retry after a
 * successful connect — so waking the device has to reconnect. And a stop/crash
 * push is best-effort: if one is missed, a dropped socket leaves the UI on
 * "Lost connection" forever, implying a reconnect that can't happen.
 *
 * Both cases resolve the same way: ask the database whether the container is
 * genuinely still running. If it is, reconnect. If it isn't, say what happened.
 * If the lookup fails, change nothing and ask again: the stream may well be live.
 */
export function useObsReconnectOnWake({
  instanceId,
  apiUrl,
  containerStatus,
  setContainerStatus,
  setStopReason,
  obsStatus,
  reconnect,
  disconnect,
}: {
  instanceId: string | null;
  apiUrl: string | null;
  containerStatus: ContainerStatus;
  setContainerStatus: (status: ContainerStatus) => void;
  setStopReason: (reason: ObsStopReason) => void;
  obsStatus: "closed" | "connecting" | "open";
  reconnect: () => void;
  disconnect: () => void;
}) {
  const askState = useCallback(
    async (): Promise<TrackedState> => (instanceId ? trackedInstanceState(await lookUpInstance(), instanceId) : "unknown"),
    [instanceId],
  );

  /** Records why the container is gone ("turned off" vs "crashed") and drops the socket. */
  const recordStop = useCallback(
    (state: "stopped" | "crashed") => {
      setStopReason(state === "crashed" ? "crashed" : "clean");
      setContainerStatus("stopped");
      disconnect();
    },
    [setStopReason, setContainerStatus, disconnect],
  );

  // Wake / focus / network-restore: reconnect rather than making the streamer
  // find a button — but only into a container that's actually still up.
  useEffect(() => {
    if (containerStatus !== "running" || obsStatus !== "closed" || !apiUrl || !instanceId) return;
    let stopAsking: (() => void) | null = null;
    const maybeReconnect = () => {
      if (document.visibilityState !== "visible") return;
      // One wake fires several of these events; they share one question.
      stopAsking?.();
      stopAsking = askUntilKnown({
        ask: askState,
        onAnswer: (state) => (state === "running" ? reconnect() : recordStop(state)),
      });
    };

    document.addEventListener("visibilitychange", maybeReconnect);
    window.addEventListener("focus", maybeReconnect);
    window.addEventListener("online", maybeReconnect);
    window.addEventListener("pageshow", maybeReconnect);
    return () => {
      stopAsking?.();
      document.removeEventListener("visibilitychange", maybeReconnect);
      window.removeEventListener("focus", maybeReconnect);
      window.removeEventListener("online", maybeReconnect);
      window.removeEventListener("pageshow", maybeReconnect);
    };
  }, [containerStatus, obsStatus, apiUrl, instanceId, reconnect, askState, recordStop]);

  // Deck open and focused, socket dropped, no push arrived: give the push a
  // moment to land, then check the source of truth.
  useEffect(() => {
    if (containerStatus !== "running" || obsStatus !== "closed" || !instanceId) return;
    return askUntilKnown({
      ask: askState,
      onAnswer: (state) => {
        if (state !== "running") recordStop(state);
      },
      delayMs: 5_000,
    });
  }, [containerStatus, obsStatus, instanceId, askState, recordStop]);
}
