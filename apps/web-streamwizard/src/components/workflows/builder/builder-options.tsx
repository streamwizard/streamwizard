"use client";

import type { OverlayElement } from "@repo/supabase/queries/overlays/workflow-players";
import { createContext, useContext } from "react";

/** Channel data the settings fields pick from, loaded once by the editor page. */
export type BuilderOptions = {
  /** Every element in the streamer's overlays, for "Which element?" and "Where should it play?". */
  elements: OverlayElement[];
  /** The overlays a new Workflow player can go in. */
  overlays: { id: string; name: string }[];
  /** Null when Twitch wouldn't list them (missing permission or a Twitch error). */
  rewards: { id: string; title: string; ours: boolean }[] | null;
  /** The step types the plan includes; null for all of them. */
  allowedStepTypes: string[] | null;
};

const EMPTY: BuilderOptions = { elements: [], overlays: [], rewards: null, allowedStepTypes: null };

export const BuilderOptionsContext = createContext<BuilderOptions>(EMPTY);

export function useBuilderOptions(): BuilderOptions {
  return useContext(BuilderOptionsContext);
}
