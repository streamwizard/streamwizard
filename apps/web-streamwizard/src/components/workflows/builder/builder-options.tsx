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
  /** What the plan includes: the step types (null for all of them) and the paid products some steps need. */
  plan: { allowedStepTypes: string[] | null; products: string[] };
};

const EMPTY: BuilderOptions = { elements: [], overlays: [], rewards: null, plan: { allowedStepTypes: null, products: [] } };

export const BuilderOptionsContext = createContext<BuilderOptions>(EMPTY);

export function useBuilderOptions(): BuilderOptions {
  return useContext(BuilderOptionsContext);
}
