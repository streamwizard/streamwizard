"use client";

import { createContext, useContext } from "react";

/** Channel data the settings fields pick from, loaded once by the editor page. */
export type BuilderOptions = {
  players: { id: string; label: string; sceneName: string }[];
  /** Null when Twitch wouldn't list them (missing permission or a Twitch error). */
  rewards: { id: string; title: string; ours: boolean }[] | null;
};

const EMPTY: BuilderOptions = { players: [], rewards: null };

export const BuilderOptionsContext = createContext<BuilderOptions>(EMPTY);

export function useBuilderOptions(): BuilderOptions {
  return useContext(BuilderOptionsContext);
}
