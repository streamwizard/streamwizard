"use client";

import { useEffect, useRef } from "react";
import type { ObsInstanceLifecyclePayload } from "@repo/types/overlay-ws";
import { LIFECYCLE_CHANNEL, connectLifecycleSocket } from "./lifecycle-socket";
import { userChannel } from "./user-channel";

interface UseObsInstanceLifecycleOptions {
  onEvent: (payload: ObsInstanceLifecyclePayload) => void;
  /** Works out what happened while the socket was gone, as the event that was missed. */
  findMissedEvent: () => Promise<ObsInstanceLifecyclePayload | null>;
}

// Subscribes to the owning user's ws-server room for OBS container lifecycle
// events (start/stop/delete/crash) pushed by the obs-instance-manager. The
// socket reconnects after a drop, and ws-server replays nothing, so each
// reconnect also looks for a missed event.
//
// Delivered via callback (not state): consumers react with imperative
// side-effects (obs.reconnect()/disconnect(), hydrating a new instance) that
// don't map cleanly onto a rendered value. The callbacks are kept in a ref so
// the socket effect can stay mounted for the page's lifetime while always
// calling the latest closure.
export function useObsInstanceLifecycle(options: UseObsInstanceLifecycleOptions): void {
  const optionsRef = useRef(options);

  // Written after commit, not during render: a render that React throws away
  // would otherwise leave the socket calling a closure that never shipped.
  useEffect(() => {
    optionsRef.current = options;
  });

  useEffect(() => {
    let mounted = true;
    const stop = connectLifecycleSocket({
      ...userChannel(LIFECYCLE_CHANNEL),
      onEvent: (payload) => optionsRef.current.onEvent(payload),
      onReconnected: async () => {
        const missed = await optionsRef.current.findMissedEvent();
        if (missed && mounted) optionsRef.current.onEvent(missed);
      },
    });
    return () => {
      mounted = false;
      stop();
    };
  }, []);
}
