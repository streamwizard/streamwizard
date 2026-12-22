"use client";

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import {
  clearLocalDraft,
  isDraftNewerThan,
  parseLocalDraft,
  type StoredContentDraft,
} from "@/lib/cms/editor/local-draft";
import { closeOpeningDraft, forgetOpeningDraft, openingDraftSnapshot } from "@/lib/cms/editor/opening-draft";
import type { ContentDraft } from "@/lib/cms/draft";

/** The snapshot is fixed while the editor is open; nothing to subscribe to. */
const subscribeToNothing = () => () => {};

export interface DraftRecoveryPrompt {
  open: boolean;
  savedAt: string | null;
  onRestore: () => void;
  onDiscard: () => void;
}

/**
 * Offers back a local copy that never reached the server.
 *
 * The offer is deliberate rather than automatic: restoring silently would
 * resurrect stale work over a save made from another tab or machine.
 */
export function useContentDraftRecovery(
  contentId: string,
  serverUpdatedAt: string,
  restore: (draft: ContentDraft) => void,
): DraftRecoveryPrompt {
  // localStorage only exists in the browser, so the server render and the
  // first client render agree on "nothing to restore".
  const raw = useSyncExternalStore(
    subscribeToNothing,
    useCallback(() => openingDraftSnapshot(contentId), [contentId]),
    () => null,
  );

  const offered: StoredContentDraft | null = useMemo(() => {
    const stored = parseLocalDraft(raw, contentId);
    return stored && isDraftNewerThan(stored, serverUpdatedAt) ? stored : null;
  }, [raw, contentId, serverUpdatedAt]);

  const [decided, setDecided] = useState(false);

  // The next visit reads what this one left behind, not what it found.
  useEffect(() => () => closeOpeningDraft(contentId), [contentId]);

  // A copy older than the server's is stale work; drop it rather than leave
  // it to be offered on some later visit.
  useEffect(() => {
    if (offered !== null || raw === null) return;
    clearLocalDraft(contentId);
    forgetOpeningDraft(contentId);
  }, [offered, raw, contentId]);

  const onRestore = useCallback(() => {
    if (offered) restore(offered.draft);
    setDecided(true);
  }, [offered, restore]);

  const onDiscard = useCallback(() => {
    clearLocalDraft(contentId);
    forgetOpeningDraft(contentId);
    setDecided(true);
  }, [contentId]);

  return { open: !decided && offered !== null, savedAt: offered?.savedAt ?? null, onRestore, onDiscard };
}
