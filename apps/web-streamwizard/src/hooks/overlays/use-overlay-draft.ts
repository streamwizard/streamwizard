"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { useOverlayStore } from "@/stores/overlay-editor-store";
import {
  clearOverlayDraft,
  createOpeningDraftReader,
  draftWithAdditions,
  writeOverlayDraft,
} from "@/lib/overlays/overlay-draft";
import type { EditorScene } from "@/lib/overlays/scene-version";

/** Long enough that a drag writes once, short enough to survive a crash. */
const DRAFT_WRITE_DEBOUNCE_MS = 1000;

/** What was found on opening is fixed until the editor closes; nothing to subscribe to. */
const subscribeToNothing = () => () => {};

export interface OverlayDraftPrompt {
  open: boolean;
  savedAt: string | null;
  /** The overlay was saved somewhere else since, and restoring would replace that. */
  savedElsewhere: boolean;
  onRestore: () => void;
  onDiscard: () => void;
}

/**
 * Keeps unsaved editor state in localStorage and offers it back when the
 * overlay is opened again, after a reload or after leaving the editor.
 *
 * The offer is deliberate rather than automatic: restoring silently would
 * resurrect stale work over changes saved from another tab or machine, which is
 * worse than losing the draft.
 */
export function useOverlayDraft(initialScene: EditorScene): OverlayDraftPrompt {
  const scene = useOverlayStore((state) => state.scene);
  const isDirty = useOverlayStore((state) => state.isDirty);
  const restoreScene = useOverlayStore((state) => state.restoreScene);

  const sceneId = initialScene.id;
  const [readOpeningDraft] = useState(createOpeningDraftReader);

  // localStorage only exists in the browser, so the server render and the first
  // client render agree on "nothing read yet" and the offer appears once hydrated.
  const opening = useSyncExternalStore(
    subscribeToNothing,
    useCallback(() => readOpeningDraft(initialScene), [readOpeningDraft, initialScene]),
    () => null
  );
  const offered = opening?.offered ?? null;

  /** The scene whose offer was answered. */
  const [decidedFor, setDecidedFor] = useState<string | null>(null);
  const open = offered !== null && decidedFor !== sceneId;
  const settled = opening !== null && !open;

  useEffect(() => {
    if (!settled || !scene || !isDirty) return;
    const timer = setTimeout(
      () => writeOverlayDraft(scene, useOverlayStore.getState().storedItemIds),
      DRAFT_WRITE_DEBOUNCE_MS
    );
    return () => clearTimeout(timer);
  }, [settled, scene, isDirty]);

  // Leaving doesn't wait for the timer above. This also puts the draft back if
  // it was thrown away in another tab while the work is still open in this one.
  useEffect(() => {
    if (!settled) return;
    const writeNow = () => {
      const { scene: current, isDirty: unsaved, storedItemIds } = useOverlayStore.getState();
      if (unsaved && current?.id === sceneId) writeOverlayDraft(current, storedItemIds);
    };
    window.addEventListener("pagehide", writeNow);
    return () => {
      window.removeEventListener("pagehide", writeNow);
      writeNow();
    };
  }, [settled, sceneId]);

  // A save, or any other return to clean, makes the draft redundant.
  useEffect(() => {
    if (!settled || !scene || isDirty) return;
    clearOverlayDraft(scene.id);
  }, [settled, scene, isDirty]);

  const onRestore = useCallback(() => {
    if (offered) {
      const { width, height } = offered.draft;
      restoreScene(initialScene, {
        ...draftWithAdditions(offered.draft, initialScene),
        width: width ?? initialScene.width,
        height: height ?? initialScene.height,
      });
      // The work is this tab's from here on, so it moves to this tab's draft.
      clearOverlayDraft(sceneId, offered.key);
      const { scene: restored, storedItemIds } = useOverlayStore.getState();
      if (restored) writeOverlayDraft(restored, storedItemIds);
    }
    setDecidedFor(sceneId);
  }, [offered, initialScene, sceneId, restoreScene]);

  const onDiscard = useCallback(() => {
    if (offered) clearOverlayDraft(sceneId, offered.key);
    setDecidedFor(sceneId);
  }, [offered, sceneId]);

  return {
    open,
    savedAt: offered?.draft.savedAt ?? null,
    savedElsewhere: opening?.savedElsewhere ?? false,
    onRestore,
    onDiscard,
  };
}
