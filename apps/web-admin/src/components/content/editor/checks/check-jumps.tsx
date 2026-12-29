"use client";

import { createContext, useCallback, useContext, useMemo, useState } from "react";
import { flushSync } from "react-dom";
import { DRAFT_FIELDS } from "@repo/cms/draft/fields";
import type { CheckPlace } from "@repo/cms/publish/place";
import type { ReadinessItem } from "@repo/cms/publish/readiness";
import { checkField, SECTION_TITLE } from "@/lib/cms/editor/dom-marks";
import { useOverview } from "../overview-context";
import { useEditorWorkspace } from "../editor-workspace";
import { showPlace } from "../show-place";
import { focusIn, showInText } from "./show-in-text";

// Clicking a publish check takes the writer to what it is about. All of it
// happens in that click: the checks run again on every key press, and a jump
// that follows them would move the cursor while someone types.

type FieldPlace = Extract<CheckPlace, { kind: "field" }>;
type Jump = (to: Pick<ReadinessItem, "place"> & { code: ReadinessItem["code"] | null }) => void;

const JumpContext = createContext<Jump>(() => {});
const TabContext = createContext<{ tab: string; setTab: (tab: string) => void }>({ tab: "details", setTab: () => {} });

/** Goes to the place of a check, once. Without a check: to a place someone clicked in the preview. */
export const useCheckJump = () => useContext(JumpContext);

/** Which tab beside the text is open. */
export const useSidebarTab = () => useContext(TabContext);

export function CheckJumps({
  onUnfold,
  onShowSidebar,
  children,
}: {
  onUnfold: (sectionId: string) => void;
  /** Shows the sidebar when the preview has its place, or focus mode hides it. */
  onShowSidebar: () => void;
  children: React.ReactNode;
}) {
  const { toc } = useOverview();
  const editors = useEditorWorkspace()?.editors;
  // A post with some structure opens on its outline; a fresh one on its details.
  const [tab, setTab] = useState(() => (toc.length > 1 ? "outline" : "details"));

  const jump = useCallback<Jump>(
    ({ code, place }) => {
      const showField = ({ field, index }: FieldPlace) => {
        const { tab } = DRAFT_FIELDS[field];
        if (tab) flushSync(() => setTab(tab));
        const holder = document.querySelector<HTMLElement>(checkField(field));
        if (!holder) return;
        if (tab) flushSync(onShowSidebar);
        const part = (index !== undefined && holder.querySelectorAll("li")[index]) || holder;
        // The sidebar scrolls inside itself. "start" would move the text next to it too.
        showPlace(part, undefined, () => "nearest");
        focusIn(part);
      };
      const showSection = (section: number) => {
        const title = document.querySelectorAll<HTMLElement>(SECTION_TITLE)[section];
        if (!title) return showField({ kind: "field", field: "sections" });
        showPlace(title, onUnfold);
        title.focus({ preventScroll: true });
      };

      if (!place) return;
      if (place.kind === "section") return showSection(place.section);
      if (place.kind === "field" && place.field !== "body") return showField(place);
      const block = place.kind === "block" ? place : null;
      const editor = editors?.find((handle) => handle.section === block?.section)?.editor;
      if (editor && showInText(editor, code, block, onUnfold)) return;
      if (block?.section !== undefined) showSection(block.section);
    },
    [editors, onUnfold, onShowSidebar],
  );
  const tabs = useMemo(() => ({ tab, setTab }), [tab]);

  return (
    <JumpContext.Provider value={jump}>
      <TabContext.Provider value={tabs}>{children}</TabContext.Provider>
    </JumpContext.Provider>
  );
}
