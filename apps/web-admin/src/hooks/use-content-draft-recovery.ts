"use client";

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { keepBothAction } from "@/actions/cms/conflict";
import { guardRequest } from "@/lib/actions/guard-request";
import type { ContentDraft, ContentType } from "@/lib/cms/draft";
import { createLocalCopy, type LocalCopy } from "@/lib/cms/editor/local-copy";
import { clearLocalDraft, isDraftBehind, type LocalDraft } from "@/lib/cms/editor/local-draft";
import { closeOpeningDraft, forgetOpeningDraft, openingDraftsSnapshot } from "@/lib/cms/editor/opening-draft";
import { isSameDraft } from "@/lib/cms/editor/same-draft";

/** The snapshot is fixed while the editor is open; nothing to subscribe to. */
const subscribeToNothing = () => () => {};
const NO_DRAFTS: readonly LocalDraft[] = [];

export interface DraftRecoveryPrompt {
  open: boolean;
  savedAt: string | null;
  /** The post was saved again after this copy was made, so restoring replaces that version. */
  behind: boolean;
  /** How many copies are left to decide on, this one included. */
  copies: number;
  onRestore: () => void;
  onDiscard: () => void;
}

/** The post as the server had it when the editor opened. */
interface OpenedPost {
  type: ContentType;
  draft: ContentDraft;
  savedAt: string | null;
  lockVersion: number;
}

/**
 * The copy this editor keeps in the browser, and the question that offers back
 * one that never reached the server.
 *
 * The offer is deliberate rather than automatic: restoring silently would put
 * older work over a save made from another tab or machine. Any copy that says
 * something else than the server is offered, whatever its date: only the
 * person who wrote it can tell which one to keep.
 */
export function useContentDraftRecovery(
  contentId: string,
  post: OpenedPost,
  restore: (draft: ContentDraft) => void,
): { copy: LocalCopy; recovery: DraftRecoveryPrompt } {
  // A copy is judged against what the editor opened with, not against a later render of the page.
  const [opened] = useState(post);
  const [copy] = useState(() => createLocalCopy(contentId, post.savedAt));

  // localStorage only exists in the browser, so the server render and the
  // first client render agree on "nothing to restore".
  const found = useSyncExternalStore(
    subscribeToNothing,
    useCallback(() => openingDraftsSnapshot(contentId), [contentId]),
    () => NO_DRAFTS,
  );
  const saved = useMemo(
    () => found.filter(({ stored }) => isSameDraft(opened.type, stored.draft, opened.draft)),
    [found, opened],
  );

  const [discarded, setDiscarded] = useState<string[]>([]);
  const [restored, setRestored] = useState(false);
  const offers = found.filter((draft) => !saved.includes(draft) && !discarded.includes(draft.key));
  const offered = offers[0] ?? null;

  // The next visit reads what this one left behind, not what it found.
  useEffect(() => () => closeOpeningDraft(contentId), [contentId]);

  // The server already has these, so there is nothing to bring back.
  useEffect(() => {
    for (const { key } of saved) {
      clearLocalDraft(key);
      forgetOpeningDraft(contentId, key);
    }
  }, [saved, contentId]);

  const onRestore = () => {
    if (!offered) return;
    copy.restore(offered);
    restore(offered.stored.draft);
    // Any other copy stays in the browser, and is offered on the next visit.
    setRestored(true);
  };

  // The question is answered right away. The copy itself only goes once the
  // post's history has it: until then it is the only place with this text.
  const onDiscard = () => {
    if (!offered) return;
    const { key, stored } = offered;
    const drop = () => {
      clearLocalDraft(key);
      forgetOpeningDraft(contentId, key);
    };
    setDiscarded((keys) => [...keys, key]);
    void guardRequest(async () => {
      const { error } = await keepBothAction({ id: contentId, type: opened.type, draft: stored.draft, contentVersion: null });
      if (!error) {
        drop();
        toast.success("Your other changes are under Revisions.");
        return;
      }
      toast.error(`Your other changes are still in this browser, because they couldn't be put under Revisions. ${error}`, {
        action: { label: "Delete them", onClick: drop },
        duration: 20_000,
      });
    });
  };

  return {
    copy,
    recovery: {
      open: !restored && offered !== null,
      savedAt: offered?.stored.savedAt ?? null,
      behind: offered !== null && isDraftBehind(offered.stored, opened),
      copies: offers.length,
      onRestore,
      onDiscard,
    },
  };
}
