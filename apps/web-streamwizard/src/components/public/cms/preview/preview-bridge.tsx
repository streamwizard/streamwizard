"use client";

import { useEffect, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { PreviewShown } from "@repo/schemas/cms-preview-messages";
import { onEditorRefresh, tellEditor, whenDrawn } from "@/lib/cms/editor-channel";

interface PreviewBridgeProps {
  /** The editor's exact origin. It's the only one this page talks to. */
  editorOrigin: string;
  /** What the server put on this page. */
  shows: PreviewShown;
}

/**
 * Connects a preview with the CMS editor it's framed in: gets the draft again
 * after a save, in place, and says which version is on screen.
 */
export function PreviewBridge({ editorOrigin, shows }: PreviewBridgeProps) {
  const router = useRouter();
  // Pending until the new page is on screen, not only until it has arrived.
  const [refreshing, startRefresh] = useTransition();

  useEffect(() => {
    const stop = onEditorRefresh(window, editorOrigin, () => startRefresh(() => router.refresh()));
    tellEditor(window, editorOrigin, { kind: "preview:ready", live: true });
    return stop;
  }, [editorOrigin, router]);

  // `shows` is a new object after every refresh, so this also answers one that changed nothing.
  useEffect(() => {
    if (refreshing) return;
    // The share card is an image of its own, drawn from the draft.
    const card = document.querySelector<HTMLImageElement>("img[data-share-card]");
    return whenDrawn(card, () => tellEditor(window, editorOrigin, { kind: "preview:shown", shows }));
  }, [editorOrigin, shows, refreshing]);

  return null;
}
