import type { ContentDraft } from "@/lib/cms/draft";
import { clearLocalDraft, newLocalDraftKey, writeLocalDraft, type LocalDraft } from "@/lib/cms/editor/local-draft";
import { forgetOpeningDraft } from "@/lib/cms/editor/opening-draft";

/** The copy one open editor keeps in this browser. */
export interface LocalCopy {
  /** Keeps text the server doesn't have yet. False when this browser couldn't store it. */
  keep: (draft: ContentDraft, lockVersion: number) => boolean;
  /** A save landed: nothing left to keep. `savedAt` is the server's draft_saved_at after it. */
  landed: (savedAt: string | null) => void;
  /** The text now builds on another save of the post, someone else's. It isn't saved itself yet. */
  rebase: (savedAt: string | null) => void;
  /** The page goes away. Only unsaved text is kept: a copy of a saved post would be offered back as lost work. True when it is kept. */
  leave: (draft: ContentDraft, lockVersion: number, unsaved: boolean) => boolean;
  /** The editor goes on with this copy. It stays stored until its text has been saved. */
  restore: (copy: LocalDraft) => void;
  /** Older text goes into the editor next: the save that stores it has to keep the version it replaces. */
  replaceNext: () => void;
  /** Older text the server doesn't have yet, from a copy or a version: its first save keeps the version it replaces. */
  isRestored: () => boolean;
}

/** `openedAt`: the server's draft_saved_at for the text the editor opened with. */
export function createLocalCopy(contentId: string, openedAt: string | null): LocalCopy {
  const own = newLocalDraftKey(contentId);
  let key = own;
  let baseSavedAt = openedAt;
  let restored = false;

  const keep: LocalCopy["keep"] = (draft, lockVersion) =>
    writeLocalDraft(key, { contentId, lockVersion, baseSavedAt, draft });
  const clear = () => {
    clearLocalDraft(key);
    forgetOpeningDraft(contentId, key);
  };

  return {
    keep,
    landed: (savedAt) => {
      clear();
      key = own;
      baseSavedAt = savedAt;
      restored = false;
    },
    rebase: (savedAt) => {
      baseSavedAt = savedAt;
    },
    leave: (draft, lockVersion, unsaved) => {
      if (unsaved) return keep(draft, lockVersion);
      clear();
      return false;
    },
    restore: (copy) => {
      key = copy.key;
      // Until it is saved it is still based on what it was based on.
      baseSavedAt = copy.stored.baseSavedAt ?? null;
      restored = true;
    },
    replaceNext: () => {
      restored = true;
    },
    isRestored: () => restored,
  };
}
