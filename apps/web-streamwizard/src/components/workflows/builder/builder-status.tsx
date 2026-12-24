"use client";

import { createContext, useContext } from "react";
import type { StepIssue } from "@/lib/workflows/step-issues";
import type { CardOutcomes } from "@/lib/workflows/try-it-outcomes";

/** Whether the workflow is on, and what the canvas shows on top of each card: problems, missing Twitch permissions and the last Try it. */
export type BuilderStatus = {
  enabled: boolean;
  issuesByNode: ReadonlyMap<string, StepIssue[]>;
  missingScopeNodes: ReadonlySet<string>;
  outcomes: CardOutcomes;
};

const EMPTY: BuilderStatus = { enabled: false, issuesByNode: new Map(), missingScopeNodes: new Set(), outcomes: new Map() };

export const BuilderStatusContext = createContext<BuilderStatus>(EMPTY);

export function useBuilderStatus(): BuilderStatus {
  return useContext(BuilderStatusContext);
}
