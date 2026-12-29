"use client";

import { useEffect, useEffectEvent, useState, type Dispatch, type SetStateAction } from "react";
import type { ContentDraft, DraftSection } from "@/lib/cms/draft";
import { SECTION_TITLE, sectionAround } from "@/lib/cms/editor/dom-marks";
import { readHeadings, writeAnchors } from "@/lib/cms/editor/heading-state";
import { createPageAnchors, keepSectionLinks, needsLink } from "@/lib/cms/editor/page-links";
import { useEditorWorkspace } from "./editor-workspace";

/** A block dragged to another editor is in both for a moment. */
const SETTLE_MS = 100;

/** The section whose title someone is typing. */
function typingSection(): string | null {
  const field = document.activeElement?.closest(SECTION_TITLE);
  return field ? sectionAround(field) : null;
}

interface PageLinksProps {
  sections: DraftSection[];
  setDraft: Dispatch<SetStateAction<ContentDraft>>;
}

/** Decides the #links of the page as people write, see lib/cms/editor/page-links. Shows nothing. */
export function PageLinks({ sections, setDraft }: PageLinksProps) {
  const workspace = useEditorWorkspace();
  const editors = workspace?.editors;
  const [pageAnchors] = useState(createPageAnchors);

  const settle = useEffectEvent(() => {
    // Only when there is something to do: asking React each time renders the editor again after every pause.
    if (sections.some(needsLink)) setDraft((current) => keepSectionLinks(current, typingSection()));
    const open = (editors ?? []).filter(({ editor }) => !editor.isDestroyed);
    const updates = pageAnchors(
      open.map(({ id, editor }) => ({ id, headings: readHeadings(editor.state, editor.view.hasFocus()) })),
      sections.flatMap(({ anchor }) => anchor ?? []),
    );
    open.forEach(({ editor }, index) => {
      if (updates[index]!.length > 0) editor.view.dispatch(writeAnchors(editor.state.tr, updates[index]!));
    });
  });

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const soon = () => {
      clearTimeout(timer);
      timer = setTimeout(() => settle(), SETTLE_MS);
    };
    // Leaving a title or a heading decides its link, a change can bring in a copy.
    document.addEventListener("focusout", soon);
    for (const { editor } of editors ?? []) editor.on("update", soon);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("focusout", soon);
      for (const { editor } of editors ?? []) editor.off("update", soon);
    };
  }, [editors]);

  return null;
}
