"use client";

import { createContext, useContext } from "react";
import type { StepIssue } from "@/lib/workflows/step-issues";
import type { CardOutcomes } from "@/lib/workflows/try-it-outcomes";

/** What the canvas shows on top of each card: problems, missing Twitch permissions and the last Try it. */
export type BuilderStatus = {
  issuesByNode: ReadonlyMap<string, StepIssue[]>;
  missingScopeNodes: ReadonlySet<string>;
  outcomes: CardOutcomes;
};

const EMPTY: BuilderStatus = { issuesByNode: new Map(), missingScopeNodes: new Set(), outcomes: new Map() };

export const BuilderStatusContext = createContext<BuilderStatus>(EMPTY);

export function useBuilderStatus(): BuilderStatus {
  return useContext(BuilderStatusContext);
}
