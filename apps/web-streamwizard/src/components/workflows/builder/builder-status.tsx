"use client";

import { createContext, useContext } from "react";

export type StepOutcome = "ok" | "skipped" | "failed" | "rescheduled";

/** What the canvas shows on top of each card: problems, missing Twitch permissions and the last Try it. */
export type BuilderStatus = {
  issuesByNode: ReadonlyMap<string, string[]>;
  missingScopeNodes: ReadonlySet<string>;
  outcomes: ReadonlyMap<string, { outcome: StepOutcome; message: string | null }>;
};

const EMPTY: BuilderStatus = { issuesByNode: new Map(), missingScopeNodes: new Set(), outcomes: new Map() };

export const BuilderStatusContext = createContext<BuilderStatus>(EMPTY);

export function useBuilderStatus(): BuilderStatus {
  return useContext(BuilderStatusContext);
}
