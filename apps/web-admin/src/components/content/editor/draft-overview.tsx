"use client";

import { createContext, useContext, useMemo, useState } from "react";
import type { TocEntry } from "@repo/cms";
import { useDraftOverview, type DraftOverviewInput } from "@/hooks/use-draft-overview";
import { CONTENT_TYPE_LABELS } from "@/lib/cms/content-types";
import type { LinkablePost } from "@/lib/cms/editor/linkable-posts";
import type { LinkTarget } from "@/lib/cms/editor/links";
import type { LiveText } from "@/lib/cms/revisions/live-marks";
import type { ReadinessItem } from "@repo/cms/publish/readiness";
import { BlockMarks } from "./checks/block-marks";
import { CheckJumps } from "./checks/check-jumps";
import { FieldChecks } from "./checks/field-checks";
import { EditorWorkspace } from "./editor-workspace";
import { LiveMarks } from "./live-marks/live-marks";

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

const OverviewContext = createContext<Overview | null>(null);
// Apart from the rest: these change with every word, and the sidebar and the publish button don't show them.
const WordCountsContext = createContext<WordCounts>({ words: 0, sectionWords: [] });

export function useOverview(): Overview {
  const overview = useContext(OverviewContext);
  if (!overview) throw new Error("useOverview needs a DraftOverview around it");
  return overview;
}

export function useWordCounts(): WordCounts {
  return useContext(WordCountsContext);
}

interface DraftOverviewProps extends Omit<DraftOverviewInput, "publishing"> {
  linkablePosts: LinkablePost[];
  siteUrl: string | null;
  /** The text on the site, to mark what differs from it. Null for no marks. */
  live: LiveText | null;
  publishedAt: string | null;
  /** Opens a folded guide section. */
  onUnfold: (sectionId: string) => void;
  /** Shows the sidebar when the preview has its place, or focus mode hides it. */
  onShowSidebar: () => void;
  children: React.ReactNode;
}

/**
 * Around the whole editor: works out what it shows about the text, and hands
 * that to the parts that show it. A component of its own, because the overview
 * follows a key press in a second render, and that one skips everything else.
 */
export function DraftOverview({
  linkablePosts,
  siteUrl,
  live,
  publishedAt,
  onUnfold,
  onShowSidebar,
  children,
  ...input
}: DraftOverviewProps) {
  const [publishing, setPublishing] = useState(false);
  const [attempted, setAttempted] = useState(false);
  if (publishing && !attempted) setAttempted(true);
  const { toc, readiness, sectionWords, words, minutes } = useDraftOverview({ ...input, publishing });
  const overview = useMemo(
    () => ({ toc, readiness, minutes, setPublishing, unfold: onUnfold }),
    [toc, readiness, minutes, onUnfold],
  );
  const counts = useMemo(() => ({ words, sectionWords }), [words, sectionWords]);
  const linkTargets = useMemo<LinkTarget[]>(
    () => [
      ...toc
        .filter((entry) => entry.text)
        .map((entry) => ({ label: entry.text, href: `#${entry.anchor}`, hint: "On this page" })),
      ...linkablePosts.map((post) => ({
        label: post.title,
        href: post.path,
        hint: `${CONTENT_TYPE_LABELS[post.type].name}${post.live ? "" : " · not live"}`,
        live: post.live,
        postId: post.id,
      })),
    ],
    [toc, linkablePosts],
  );
  return (
    <OverviewContext.Provider value={overview}>
      <WordCountsContext.Provider value={counts}>
        <EditorWorkspace linkTargets={linkTargets} siteUrl={siteUrl}>
          <BlockMarks />
          <CheckJumps onUnfold={onUnfold} onShowSidebar={onShowSidebar}>
            <FieldChecks attempted={attempted}>
              <LiveMarks live={live} publishedAt={publishedAt} draft={input.draft}>
                {children}
              </LiveMarks>
            </FieldChecks>
          </CheckJumps>
        </EditorWorkspace>
      </WordCountsContext.Provider>
    </OverviewContext.Provider>
  );
}

export function ReadingTime() {
  const { minutes } = useOverview();
  const { words } = useWordCounts();
  return (
    <>
      {words} words · {minutes} min read
    </>
  );
}
