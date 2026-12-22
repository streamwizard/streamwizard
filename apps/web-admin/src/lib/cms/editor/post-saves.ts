import type { ReadOnlyReason } from "@repo/cms/edit-lock";
import type { ContentDraft, ContentType, DraftSaveKind } from "@/lib/cms/draft";
import { mergedFirstText } from "@/lib/cms/editor/conflict-text";
import type { LocalCopy } from "@/lib/cms/editor/local-copy";
import { isCovered, mergeDrafts, type Clash } from "@/lib/cms/editor/merge-drafts";
import { moveWithLock, type MoveRefused, type MoveResult } from "@/lib/cms/editor/move";
import { isSameDraft } from "@/lib/cms/editor/same-draft";
import type { KeepBothRequest, SaveDraftRequest, SaveDraftResult } from "@/lib/cms/save-draft";
import type { SaveDraft, SaveOutcome } from "@/lib/save-chain";
import type { TheirVersion } from "@/types/cms";

// What one open editor knows about the post on the server, and what each
// answer to a save means for it. When and in which order it saves is up to
// useAutosave. Pure: the hook (use-post-saves) adds React and the messages.
//
// Someone else's save in between is merged with the text here. What both
// changed is a conflict: nothing is sent until the admin chose, and the choice
// only counts once both sides are kept in the post's history.

/**
 * Two numbers, because they answer different questions. `contentVersion` goes
 * up when the text changes, and a save is checked on it. `lockVersion` goes up
 * with everything, and publishing, scheduling and the trash are checked on it.
 */
export interface PostVersion {
  lockVersion: number;
  contentVersion: number;
}

/** The post as the page has it, which a refresh can bring up to date. */
export interface PostPage extends PostVersion {
  inTrash: boolean;
}

export type SaveRequest = Omit<SaveDraftRequest, "id" | "type">;

/** The side of a conflict the draft goes on with. */
export type Side = "mine" | "theirs";

/** What both changed, and what is needed to show it. */
export interface Conflict {
  theirs: TheirVersion;
  clashes: Clash[];
  /** Both ways out, for the text as it is on screen by then. Neither is saved yet. */
  sides: (mine: ContentDraft) => Record<Side, ContentDraft>;
  /** The text here is also stored in this browser. */
  kept: boolean;
}

export interface PostSavesHandlers {
  /** The text on screen, with the last keystroke in it. */
  newest: () => ContentDraft;
  /** Sends one save. `kept`: the text is also in this browser. Null when the admin has to sign in first. */
  send: (request: SaveRequest, kept: boolean) => Promise<SaveDraftResult | null>;
  /** Puts both sides in the history. Null when the admin has to sign in first. */
  keepBoth: (
    request: Pick<KeepBothRequest, "draft" | "contentVersion">,
    kept: boolean,
  ) => Promise<{ error: string | null; theirs: TheirVersion | null; locked?: ReadOnlyReason } | null>;
  /** `moved`: something else happened to the post since this editor last heard, like a publish. */
  onSaved: (draft: ContentDraft, result: SaveDraftResult, moved: boolean) => void;
  /** The lock version this editor holds now, after a save, a move, a merge or a reload of the page. */
  onVersion: (lockVersion: number) => void;
  /**
   * The text on screen has to become this one before the call returns: it is
   * saved next. `chose`: the side the admin picked, null when there was nothing to pick.
   */
  onMerged: (draft: ContentDraft, theirs: TheirVersion, chose: Side | null) => void;
  /** Both changed the same thing. Nothing is sent until the admin chose; what is typed stays in this browser. */
  onConflict: (conflict: Conflict) => void;
  /** The server answered that it didn't save. `final`: it won't, as long as the text stays like this. */
  onRefused: (message: string, final: boolean, kind: DraftSaveKind) => void;
  /** The post can't be edited anymore, and why. Null: it can again. What is typed stays in this browser. */
  onLocked: (reason: ReadOnlyReason | null) => void;
  /** The two sides couldn't be kept, so the choice doesn't count and nothing changed. */
  onNotKept: (message: string) => void;
}

export interface PostSavesOptions extends PostSavesHandlers {
  type: ContentType;
  /** The text the editor opened with. */
  draft: ContentDraft;
  opened: PostVersion;
  copy: LocalCopy;
}

export interface PostSaves {
  /** From now on these. A component has new ones after every render. */
  update: (handlers: PostSavesHandlers) => void;
  /** One save. Rejects when the request itself failed: it may have landed all the same. */
  save: (draft: ContentDraft, kind: DraftSaveKind, unsaved: boolean) => Promise<SaveOutcome>;
  /** Answers the conflict, then saves the text that comes out of it. For the save queue, in place of a save. */
  choose: (side: Side) => SaveDraft<ContentDraft>;
  /**
   * What to run once everything is saved, for an action that moves the post: it
   * gets the lock version this editor holds, and the one it returns is kept.
   * Call this when the admin asks for the move. When someone else's changes are
   * added before it runs, it doesn't: nobody publishes text they haven't seen.
   */
  move: <R extends MoveResult>(action: (lockVersion: number) => Promise<R>) => () => Promise<R | MoveRefused>;
  /** Keeps the text in this browser while it is unsaved, and lets the copy go when it isn't. True when it is kept. */
  park: (draft: ContentDraft, unsaved: boolean) => boolean;
  /**
   * The page was loaded again. A post that was only moved since is followed;
   * newer text comes with the next save. One that came back from the trash is saved again.
   */
  follow: (page: PostPage) => void;
  /** The post went to the trash: nothing is sent until it is back. */
  close: () => void;
}

/** Unanswered saves to remember. Offline they add up, and any of the last few can have landed. */
const MOST_UNANSWERED = 20;
/** Merges in a row without a save in between. Then it waits like after a failed save. */
const MOST_MERGES = 5;
/** Tries to keep a text that goes on changing. */
const MOST_KEEPS = 5;

export function createPostSaves({ type, draft: openedWith, opened, copy, ...first }: PostSavesOptions): PostSaves {
  let handlers: PostSavesHandlers = first;
  const editorId = crypto.randomUUID();
  const lock = { current: opened.lockVersion };
  let contentVersion = opened.contentVersion;
  let saveNumber = 0;
  /** Why nothing is sent, and the lock version this editor held by then. */
  let stopped: { reason: ReadOnlyReason; at: number } | null = null;
  /** The last text both this editor and the server had. */
  let base = openedWith;
  /** What was sent since without hearing whether it landed. */
  let sent: ContentDraft[] = [];
  /** `base` is what someone else saved, and nothing was sent since. When they did. */
  let theirSave: { savedAt: string | null } | null = null;
  /** The admin chose, and both sides are in the history: the save after it has nothing left to keep. */
  let resolved = false;
  let conflict: Conflict | null = null;
  /** The version that went into this text last. */
  let lastMerge: TheirVersion | null = null;
  let mergesInARow = 0;

  const hold = (lockVersion: number) => {
    lock.current = lockVersion;
    handlers.onVersion(lockVersion);
  };

  const stop = (reason: ReadOnlyReason) => {
    stopped = { reason, at: lock.current };
    handlers.onLocked(reason);
  };

  /**
   * The text goes on from their version. Shown first: if that fails, the next
   * save still says it was written on the old one, and is refused again.
   */
  const adopt = (draft: ContentDraft, theirs: TheirVersion, chose: Side | null) => {
    handlers.onMerged(draft, theirs, chose);
    hold(theirs.lockVersion);
    contentVersion = theirs.contentVersion;
    base = theirs.draft;
    sent = [];
    theirSave = { savedAt: theirs.savedAt };
    resolved = chose !== null;
    conflict = null;
    lastMerge = theirs;
    // The save that comes right after this keeps the text in this browser.
    copy.rebase(theirs.savedAt);
  };

  const ask = (theirs: TheirVersion, clashes: Clash[]) => {
    const sides = { type, base, sent, theirs: theirs.draft };
    const kept = copy.keep(handlers.newest(), lock.current);
    conflict = { theirs, clashes, kept, sides: (mine) => mergeDrafts({ ...sides, mine }) };
    handlers.onConflict(conflict);
  };

  const mergeWith = (theirs: TheirVersion) =>
    mergeDrafts({ type, base, sent, mine: handlers.newest(), theirs: theirs.draft });

  /** Someone else saved. Both sets of changes in one text, or a question when that can't be. */
  const settle = (theirs: TheirVersion): SaveOutcome => {
    const merged = mergeWith(theirs);
    if (merged.clashes.length > 0) {
      ask(theirs, merged.clashes);
      return false;
    }
    adopt(merged.mine, theirs, null);
    mergesInARow += 1;
    return mergesInARow > MOST_MERGES ? "retry" : "again";
  };

  const save: PostSaves["save"] = async (draft, kind, unsaved) => {
    // Kept here first: if the request never lands, or there won't be one, the text survives the tab.
    const kept = unsaved && copy.keep(draft, lock.current);
    if (stopped || conflict) return false;
    // Their version already says all of this.
    if (kind === "autosave" && theirSave && isSameDraft(type, draft, base)) {
      copy.landed(theirSave.savedAt);
      resolved = false;
      mergesInARow = 0;
      return true;
    }
    // A version asked for right after a restore or a choice is a second save: the
    // first one has its own way of keeping what it replaces.
    if (kind === "manual" && (resolved || copy.isRestored())) {
      const earlier = await save(draft, "restore", unsaved);
      if (earlier !== true) return earlier;
    }
    saveNumber += 1;
    theirSave = null;
    const before = sent;
    if (sent.at(-1) !== draft) sent = [...sent, draft].slice(-MOST_UNANSWERED);
    const request = {
      draft,
      kind: resolved ? "resolved" : copy.isRestored() ? "restore" : kind,
      contentVersion,
      editorId,
      saveNumber,
    } as const;
    const result = await handlers.send(request, kept);
    if (!result) return false;
    // A clear no: this one didn't land.
    if (result.conflict || result.final) sent = before;
    // Without their version there is nothing to compare with yet.
    if (result.conflict) return result.theirs ? settle(result.theirs) : "retry";
    if (result.error || result.lockVersion === null || result.contentVersion === null) {
      if (result.locked) stop(result.locked);
      handlers.onRefused(result.error ?? "Couldn't save.", result.final, kind);
      return result.final ? false : "retry";
    }
    const moved = result.lockVersion !== lock.current + 1;
    hold(result.lockVersion);
    contentVersion = result.contentVersion;
    base = draft;
    sent = [];
    resolved = false;
    mergesInARow = 0;
    copy.landed(result.savedAt);
    handlers.onSaved(draft, result, moved);
    return true;
  };

  const choose = async (side: Side): Promise<SaveOutcome> => {
    for (let tries = 0; conflict && tries < MOST_KEEPS; tries++) {
      const { theirs, clashes } = conflict;
      const mine = handlers.newest();
      const merged = mergeWith(theirs);
      // Typing went on, and now they differ in something the question didn't name.
      if (!isCovered(merged.clashes, clashes)) {
        ask(theirs, merged.clashes);
        return false;
      }
      const kept = copy.keep(mine, lock.current);
      const result = await handlers.keepBoth({ draft: mine, contentVersion: theirs.contentVersion }, kept);
      if (!result) return false;
      // They saved again: this is another question, or none anymore.
      if (result.theirs) return settle(result.theirs);
      if (result.error) {
        if (result.locked) stop(result.locked);
        handlers.onNotKept(result.error);
        return false;
      }
      // Typed meanwhile: that isn't in the history yet.
      if (handlers.newest() !== mine) continue;
      adopt(merged[side], theirs, side);
      return "again";
    }
    if (conflict) handlers.onNotKept("Your text was still changing, so nothing happened yet. Try again.");
    return false;
  };

  return {
    update: (next) => {
      handlers = next;
    },
    save,
    choose: (side) => {
      let chosen = false;
      return async (draft, unsaved) => {
        if (chosen || !conflict) return save(draft, "autosave", unsaved);
        const outcome = await choose(side);
        chosen = outcome === "again";
        return outcome;
      };
    },
    move: (action) => {
      const seen = lastMerge;
      return async () =>
        lastMerge && lastMerge !== seen
          ? { error: mergedFirstText(lastMerge), lockVersion: null }
          : moveWithLock(lock, action).finally(() => handlers.onVersion(lock.current));
    },
    park: (draft, unsaved) => copy.leave(draft, lock.current, unsaved),
    follow: (page) => {
      // Every trip to the trash raises the lock version, so a page from before it says nothing.
      if (stopped?.reason === "trash" && !page.inTrash && page.lockVersion > stopped.at) {
        stopped = null;
        handlers.onLocked(null);
      }
      if (page.contentVersion === contentVersion && page.lockVersion > lock.current) hold(page.lockVersion);
    },
    close: () => stop("trash"),
  };
}
