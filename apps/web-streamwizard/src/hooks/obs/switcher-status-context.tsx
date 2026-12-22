"use client";

import { createContext, useContext, type ReactNode } from "react";
import { useAutoSwitcherStatus } from "./use-auto-switcher-status";

type SwitcherStatusValue = ReturnType<typeof useAutoSwitcherStatus>;

const SwitcherStatusContext = createContext<SwitcherStatusValue>({ status: null, connected: false });

/**
 * One status socket for a subtree. A frame re-renders only the components
 * that read it (useSwitcherStatus), not the page that holds the provider:
 * the children are elements that page already made.
 */
export function SwitcherStatusProvider({ children }: { children: ReactNode }) {
  const value = useAutoSwitcherStatus();
  return <SwitcherStatusContext.Provider value={value}>{children}</SwitcherStatusContext.Provider>;
}

export function useSwitcherStatus(): SwitcherStatusValue {
  return useContext(SwitcherStatusContext);
}
