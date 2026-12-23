"use client";

import { createContext, useContext, type ReactNode } from "react";
import type { LiveEntry, LiveStates } from "./live-state";

// Only a live overlay mounts the provider. In the editor a timer that waits for
// a workflow shows its full time.
const LiveStatesContext = createContext<LiveStates | null>(null);

export function LiveStatesProvider({ states, children }: { states: LiveStates; children: ReactNode }) {
  return <LiveStatesContext.Provider value={states}>{children}</LiveStatesContext.Provider>;
}

export function useLiveEntry(itemId: string): LiveEntry | null {
  return useContext(LiveStatesContext)?.get(itemId) ?? null;
}
