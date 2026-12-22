import type { ContentDraft, DraftSaveKind } from "@/lib/cms/draft";
import type { LocalCopy } from "@/lib/cms/editor/local-copy";
import { moveWithLock, type MoveResult } from "@/lib/cms/editor/move";
import type { SaveDraftRequest, SaveDraftResult } from "@/lib/cms/save-draft";
import type { SaveOutcome } from "@/lib/save-chain";

// What one open editor knows about the post on the server, and what each
// answer to a save means for it. When and in which order it saves is up to
// useAutosave. Pure: the hook (use-post-saves) adds React and the messages.

/**
 * Two numbers, because they answer different questions. `contentVersion` goes
 * up when the text changes, and a save is checked on it. `lockVersion` goes up
 * with everything, and publishing, scheduling and the trash are checked on it.
 */
export interface PostVersion {
  lockVersion: number;
  contentVersion: number;
}

export type SaveRequest = Omit<SaveDraftRequest, "id" | "type">;

export interface PostSavesHandlers {
  /** Sends one save. `kept`: the text is also in this browser. Null when the admin has to sign in first. */
  send: (request: SaveRequest, kept: boolean) => Promise<SaveDraftResult | null>;
  /** `moved`: something else happened to the post since this editor last heard, like a publish. */
  onSaved: (draft: ContentDraft, result: SaveDraftResult, moved: boolean) => void;
  /** The lock version this editor holds now, after a save, a move or a reload of the page. */
  onVersion: (lockVersion: number) => void;
  /** Someone else changed the text. Nothing is sent anymore; what is typed stays in this browser. */
  onConflict: () => void;
  /** The server answered that it didn't save. `final`: it won't, as long as the text stays like this. */
  onRefused: (message: string, final: boolean, kind: DraftSaveKind) => void;
}

export interface PostSavesOptions extends PostSavesHandlers {
  opened: PostVersion;
  copy: LocalCopy;
}

export interface PostSaves {
  /** From now on these. A component has new ones after every render. */
  update: (handlers: PostSavesHandlers) => void;
  /** One save. Rejects when the request itself failed: it may have landed all the same. */
  save: (draft: ContentDraft, kind: DraftSaveKind, unsaved: boolean) => Promise<SaveOutcome>;
  /** Runs an action that moves the post with the lock version this editor holds, and keeps the one it returns. */
  move: <R extends MoveResult>(action: (lockVersion: number) => Promise<R>) => Promise<R>;
  /** Keeps the text in this browser while it is unsaved, and lets the copy go when it isn't. */
  park: (draft: ContentDraft, unsaved: boolean) => void;
  /** The page was loaded again. A post that was only moved since is followed; newer text stays a conflict. */
  follow: (page: PostVersion) => void;
  /** The post is in the trash: nothing is sent anymore. */
  close: () => void;
}

export function createPostSaves({ opened, copy, ...first }: PostSavesOptions): PostSaves {
  let handlers: PostSavesHandlers = first;
  const editorId = crypto.randomUUID();
  const lock = { current: opened.lockVersion };
  let contentVersion = opened.contentVersion;
  let saveNumber = 0;
  let stopped = false;

  const hold = (lockVersion: number) => {
    lock.current = lockVersion;
    handlers.onVersion(lockVersion);
  };

  const save: PostSaves["save"] = async (draft, kind, unsaved) => {
    // Kept here first: if the request never lands, or there won't be one, the text survives the tab.
    const kept = unsaved && copy.keep(draft, lock.current);
    if (stopped) return false;
    // A version asked for right after a restore is a second save: the first keeps what the restore replaces.
    if (kind === "manual" && copy.isRestored()) {
      const restored = await save(draft, "restore", unsaved);
      if (restored !== true) return restored;
    }
    saveNumber += 1;
    const request = {
      draft,
      kind: copy.isRestored() ? "restore" : kind,
      contentVersion,
      editorId,
      saveNumber,
    } as const;
    const result = await handlers.send(request, kept);
    if (!result) return false;
    if (result.conflict) {
      stopped = true;
      handlers.onConflict();
      return false;
    }
    if (result.error || result.lockVersion === null || result.contentVersion === null) {
      handlers.onRefused(result.error ?? "Couldn't save.", result.final, kind);
      return result.final ? false : "retry";
    }
    const moved = result.lockVersion !== lock.current + 1;
    hold(result.lockVersion);
    contentVersion = result.contentVersion;
    copy.landed(result.savedAt);
    handlers.onSaved(draft, result, moved);
    return true;
  };

  return {
    update: (next) => {
      handlers = next;
    },
    save,
    move: (action) => moveWithLock(lock, action).finally(() => handlers.onVersion(lock.current)),
    park: (draft, unsaved) => copy.leave(draft, lock.current, unsaved),
    follow: (page) => {
      if (page.contentVersion === contentVersion && page.lockVersion > lock.current) hold(page.lockVersion);
    },
    close: () => {
      stopped = true;
    },
  };
}
