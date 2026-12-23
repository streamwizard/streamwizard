"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { useOverlayStore } from "@/stores/overlay-editor-store";
import {
  clearOverlayDraft,
  createOpeningDraftReader,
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
  const setScene = useOverlayStore((state) => state.setScene);
  const markDirty = useOverlayStore((state) => state.markDirty);

  const sceneId = initialScene.id;
  const [readOpeningDraft] = useState(createOpeningDraftReader);

  // localStorage only exists in the browser, so the server render and the first
  // client render agree on "nothing read yet" and the offer appears once hydrated.
  const opening = useSyncExternalStore(
    subscribeToNothing,
    useCallback(() => readOpeningDraft(initialScene), [readOpeningDraft, initialScene]),
    () => null
  );
  const offered = opening?.draft ?? null;

  /** The scene whose offer was answered. */
  const [decidedFor, setDecidedFor] = useState<string | null>(null);
  const open = offered !== null && decidedFor !== sceneId;
  const settled = opening !== null && !open;

  useEffect(() => {
    if (!settled || !scene || !isDirty) return;
    const timer = setTimeout(() => writeOverlayDraft(scene), DRAFT_WRITE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [settled, scene, isDirty]);

  // A save, or any other return to clean, makes the draft redundant. So does
  // opening the overlay with a draft that is too old to offer.
  useEffect(() => {
    if (!settled || !scene || isDirty) return;
    clearOverlayDraft(scene.id);
  }, [settled, scene, isDirty]);

  const onRestore = useCallback(() => {
    if (offered) {
      setScene({
        ...initialScene,
        width: offered.width ?? initialScene.width,
        height: offered.height ?? initialScene.height,
        items: offered.items,
        groups: offered.groups,
      });
      // setScene lands a clean scene; restored work is unsaved by definition.
      markDirty();
    }
    setDecidedFor(sceneId);
  }, [offered, initialScene, sceneId, setScene, markDirty]);

  const onDiscard = useCallback(() => {
    clearOverlayDraft(sceneId);
    setDecidedFor(sceneId);
  }, [sceneId]);

  return {
    open,
    savedAt: offered?.savedAt ?? null,
    savedElsewhere: opening?.savedElsewhere ?? false,
    onRestore,
    onDiscard,
  };
}
