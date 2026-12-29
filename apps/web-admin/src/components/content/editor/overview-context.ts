"use client";

import { createContext, useContext } from "react";
import type { TocEntry } from "@repo/cms";
import type { ReadinessItem } from "@repo/cms/publish/readiness";

// What the editor's parts show about the text. DraftOverview works it out and
// provides it. It is apart from that component, which renders some of the parts
// that read it.

interface Overview {
  /** The page's headings, in order, with their links. */
  toc: TocEntry[];
  /** What the publish checks say. */
  readiness: ReadinessItem[];
  minutes: number;
  /** The publish or schedule dialog opened or closed: while it is open, all this is about the draft as it is now. */
  setPublishing: (publishing: boolean) => void;
  /** Opens a folded guide section. */
  unfold: (sectionId: string) => void;
}

interface WordCounts {
  words: number;
  /** Of each section's text, in order. */
  sectionWords: number[];
}

export const OverviewContext = createContext<Overview | null>(null);
// Apart from the rest: these change with every word, and the sidebar and the publish button don't show them.
export const WordCountsContext = createContext<WordCounts>({ words: 0, sectionWords: [] });

export function useOverview(): Overview {
  const overview = useContext(OverviewContext);
  if (!overview) throw new Error("useOverview needs a DraftOverview around it");
  return overview;
}

export function useWordCounts(): WordCounts {
  return useContext(WordCountsContext);
}
