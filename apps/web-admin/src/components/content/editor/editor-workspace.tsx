"use client";

import { createContext, useCallback, useContext, useMemo, useRef, useState } from "react";
import type { Editor } from "@tiptap/react";
import type { BlockOption } from "@/lib/cms/editor/blocks";
import type { LinkTarget } from "@/lib/cms/editor/links";

// Everything the rich text editors on one page share: a single formatting
// toolbar that follows whichever editor was focused last, the list of all
// editors (find and replace works across them), and the places a link can
// point to. Those change as headings are typed, so they have a context of their
// own: only what shows a link renders again, not every editor. Outside a
// workspace a RichTextEditor brings its own toolbar.

export type EditorDialog = "image" | "link" | "embed" | "docx";

export interface EditorHandle {
  id: string;
  /** "Intro", "Section 2 text", … */
  label: string;
  /** The guide section it is the text of. Undefined for the body or intro. */
  section?: number;
  editor: Editor;
  /** The blocks it offers (blocksFor), so the toolbar shows the right ones. */
  blocks: readonly BlockOption[];
  open: (dialog: EditorDialog) => void;
}

interface Workspace {
  register: (handle: EditorHandle) => () => void;
  focus: (id: string) => void;
  /** The editor the toolbar works on: the last one focused, else the first. */
  active: EditorHandle | null;
  /** Every editor on the page, in the order they mounted. */
  editors: EditorHandle[];
  /** The public site, to open a link that is only a path. */
  siteUrl: string | null;
  /** Starts a comment on what is selected in this editor. */
  comment: (editor: Editor) => void;
  /** For the comments themselves: what `comment` does, until the function it returns is called. */
  takeComments: (start: (editor: Editor) => void) => () => void;
}

const WorkspaceContext = createContext<Workspace | null>(null);
const LinkTargetsContext = createContext<LinkTarget[]>([]);

export function useEditorWorkspace(): Workspace | null {
  return useContext(WorkspaceContext);
}

export function useLinkTargets(): LinkTarget[] {
  return useContext(LinkTargetsContext);
}

export function EditorWorkspace({
  linkTargets,
  siteUrl,
  children,
}: Pick<Workspace, "siteUrl"> & { linkTargets: LinkTarget[]; children: React.ReactNode }) {
  const [handles, setHandles] = useState<EditorHandle[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);

  const register = useCallback((handle: EditorHandle) => {
    setHandles((current) => [...current.filter((h) => h.id !== handle.id), handle]);
    return () => setHandles((current) => current.filter((h) => h.id !== handle.id));
  }, []);

  const startComment = useRef<((editor: Editor) => void) | null>(null);
  const comment = useCallback((editor: Editor) => startComment.current?.(editor), []);
  const takeComments = useCallback((start: (editor: Editor) => void) => {
    startComment.current = start;
    return () => {
      startComment.current = null;
    };
  }, []);

  const value = useMemo<Workspace>(
    () => ({
      register,
      focus: setActiveId,
      active: handles.find((handle) => handle.id === activeId) ?? handles[0] ?? null,
      editors: handles,
      siteUrl,
      comment,
      takeComments,
    }),
    [register, handles, activeId, siteUrl, comment, takeComments],
  );

  return (
    <WorkspaceContext.Provider value={value}>
      <LinkTargetsContext.Provider value={linkTargets}>{children}</LinkTargetsContext.Provider>
    </WorkspaceContext.Provider>
  );
}
