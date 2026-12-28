"use client";

import { createContext, useContext } from "react";

/** Saving from inside a settings panel, for what needs the workflow saved first. */
type BuilderSave = {
  busy: boolean;
  /** Saves the edits, then does `next`. When the save fails the streamer hears why, and `next` doesn't happen. */
  saveThen(next: () => void): void;
};

export const BuilderSaveContext = createContext<BuilderSave>({ busy: false, saveThen: () => {} });

export function useBuilderSave(): BuilderSave {
  return useContext(BuilderSaveContext);
}
