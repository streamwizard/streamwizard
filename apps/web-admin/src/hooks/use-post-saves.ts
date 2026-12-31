"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { unstable_isUnrecognizedActionError, useRouter } from "next/navigation";
import { toast } from "sonner";
import type { ReadOnlyReason } from "@repo/cms/edit-lock";
import { keepBothAction } from "@/actions/cms/conflict";
import { saveDraftAction, trashContentAction } from "@/actions/cms/content";
import { isReadableDraft } from "@/components/content/editor/blocks/readable";
import { useAutosave } from "@/hooks/use-autosave";
import { useSignInProblem } from "@/hooks/use-sign-in-problem";
import { useSignInRetry } from "@/hooks/use-sign-in-retry";
import { tellRequestFailure } from "@/lib/actions/guard-request";
import type { ContentDraft, ContentType, DraftSaveKind } from "@/lib/cms/draft";
import { NEWER, choseText, mergedText } from "@/lib/cms/editor/conflict-text";
import type { LeftOut } from "@/lib/cms/editor/left-out";
import type { LocalCopy } from "@/lib/cms/editor/local-copy";
import type { MoveRefused, MoveResult } from "@/lib/cms/editor/move";
import {
  createPostSaves,
  type Conflict,
  type PostSavesHandlers,
  type PostPage,
  type Side,
} from "@/lib/cms/editor/post-saves";
import type { SaveOutcome } from "@/lib/save-chain";
import type { TheirVersion } from "@/types/cms";

/** One toast for saving, however often it fails. */
const SAVE_TOAST = "save-draft";
/** One toast for other people's saves, however many come in. */
const MERGE_TOAST = "merged-draft";

interface OpenPost {
  id: string;
  type: ContentType;
  draft: ContentDraft;
  /** The draft with the last key press in it, which `draft` may not have yet. */
  newest: () => ContentDraft;
  /** Puts another text on screen: this one, with someone else's changes in it. */
  show: (merged: ContentDraft, theirs: TheirVersion) => void;
  /** The post's versions as the page has them. A refresh can bring newer ones. */
  page: PostPage;
  copy: LocalCopy;
  /** Nothing is sent. What was typed before that stays in this browser, and is saved once this ends. */
  readOnly: boolean;
  /** The post can't be edited anymore, and why. Null: it can again. */
  onLocked: (reason: ReadOnlyReason | null) => void;
  onLeftOut: (saved: ContentDraft, leftOut: LeftOut) => void;
}

/**
 * Everything an open post sends to the server, in one queue: autosave, "Save
 * version", publishing and its relatives, the trash, and the last save when
 * the editor closes. Also what the editor shows about it.
 */
export function usePostSaves({ id, type, draft, newest, show, page, copy, readOnly, onLocked, onLeftOut }: OpenPost) {
  const router = useRouter();
  const signIn = useSignInProblem();
  const [question, setQuestion] = useState<Conflict | null>(null);
  const [choosing, setChoosing] = useState(false);
  // The lock version this editor holds. The side-by-side preview compares what it shows with it.
  const [version, setVersion] = useState(page.lockVersion);
  // When the last save here changed the content. The page's own time is from when it was rendered.
  const [savedAt, setSavedAt] = useState<string | null>(null);

  // Read-only with unsaved text: whether this browser has it. Null without any.
  const [held, setHeld] = useState<boolean | null>(null);

  // The back button shows a page as it was last loaded, so after a save it would open
  // the old text again. Leaving the post makes Next load the pages in the history anew.
  const savedHere = useRef(false);
  const left = useRef(false);
  useEffect(() => {
    left.current = false;
    return () => {
      left.current = true;
      if (savedHere.current) router.refresh();
    };
  }, [router]);

  const isReadable = (theirs: TheirVersion | null | undefined) => !theirs || isReadableDraft(type, theirs.draft);

  const handlers: PostSavesHandlers = {
    newest,
    send: async (request, kept) => {
      const result = await signIn.watch(kept, () => saveDraftAction({ id, type, ...request }));
      if (!result || isReadable(result.theirs)) return result;
      return { ...result, conflict: false, final: true, error: NEWER, locked: "newer" as const };
    },
    keepBoth: async (request, kept) => {
      const result = await signIn.watch(kept, () => keepBothAction({ id, type, ...request }));
      return !result || isReadable(result.theirs) ? result : { ...result, theirs: null, error: NEWER, locked: "newer" as const };
    },
    onSaved: (draft, result, moved) => {
      toast.dismiss(SAVE_TOAST);
      savedHere.current = true;
      setSavedAt(result.savedAt);
      if (result.leftOut) onLeftOut(draft, result.leftOut);
      if (result.removed > 0) toast.warning("Some pasted content isn't supported here and was left out when saving.");
      // Published, scheduled or taken down by someone else: show where the post is now.
      // Or this was the last save, and it landed after the editor closed.
      if (moved || left.current) router.refresh();
    },
    onVersion: setVersion,
    onMerged: (merged, theirs, chose) => {
      // On screen before the next key press, which would go on from the old text.
      flushSync(() => {
        show(merged, theirs);
        setQuestion(null);
        setSavedAt(theirs.savedAt);
      });
      autosave.change(merged);
      const message = chose ? choseText(chose, theirs) : mergedText(theirs);
      toast.success(message, { id: MERGE_TOAST, duration: 10_000 });
      router.refresh();
    },
    onConflict: setQuestion,
    onLocked: (reason) => {
      onLocked(reason);
      // The page knows more than this answer does, like that the post is off the site now.
      if (reason === "trash") router.refresh();
    },
    onNotKept: (message) => toast.error(message, { id: SAVE_TOAST }),
    onRefused: (message, final, kind) => {
      // The status line says that autosave goes on trying. The rest needs the admin.
      if (final || kind !== "autosave") toast.error(message, { id: SAVE_TOAST });
    },
  };
  // eslint-disable-next-line react-hooks/refs -- the handlers read their refs when a save answers, never while rendering
  const [post] = useState(() => createPostSaves({ type, draft, opened: page, copy, ...handlers }));
  useEffect(() => post.update(handlers));

  const save = async (value: ContentDraft, unsaved: boolean, kind: DraftSaveKind): Promise<SaveOutcome> => {
    if (readOnly) {
      const kept = post.park(value, unsaved);
      setHeld(unsaved ? kept : null);
      return false;
    }
    setHeld(null);
    try {
      return await post.save(value, kind, unsaved);
    } catch (error) {
      // After a deploy this tab can't save anymore, however often it tries.
      const outdated = unstable_isUnrecognizedActionError(error);
      if (outdated || kind === "manual") tellRequestFailure(error, SAVE_TOAST);
      return outdated ? false : "retry";
    }
  };
  const autosave = useAutosave(
    draft,
    (value, unsaved) => save(value, unsaved, "autosave"),
    (value, unsaved) => void post.park(value, unsaved),
  );
  const { flush, flushThen, saveNow, hasUnsaved, park } = autosave;

  const { lockVersion, contentVersion, inTrash } = page;
  useEffect(
    () => post.follow({ lockVersion, contentVersion, inTrash }),
    [post, lockVersion, contentVersion, inTrash],
  );

  // Read-only from here on: keeps what is unsaved in this browser. Editable again: sends it.
  useEffect(() => {
    if (hasUnsaved()) void flush();
  }, [readOnly, hasUnsaved, flush]);

  // pagehide fires where beforeunload doesn't (iOS, bfcache), and localStorage
  // is synchronous, so it always completes.
  useEffect(() => {
    window.addEventListener("pagehide", park);
    return () => window.removeEventListener("pagehide", park);
  }, [park]);

  // Back online: send what's waiting now instead of at the next try.
  useEffect(() => {
    const retry = () => void flush();
    window.addEventListener("online", retry);
    return () => window.removeEventListener("online", retry);
  }, [flush]);

  // With nothing left to save there is nothing to wait for either.
  useSignInRetry(signIn.refused !== null, () => (hasUnsaved() ? void flush() : signIn.forget()));

  /** Null when the last changes couldn't be saved, and then `action` didn't run. The same function on every render. */
  const move = useCallback(
    async <R extends MoveResult>(action: (lockVersion: number) => Promise<R>): Promise<R | MoveRefused | null> => {
      const result = await flushThen(post.move(action));
      // Refused, often because the post was moved in the meantime: show where it is now.
      if (result?.error) router.refresh();
      return result;
    },
    [flushThen, post, router],
  );

  /** Null when the last changes couldn't be saved, unless `anyway`. */
  const trash = async (anyway: boolean) => {
    const run = post.move(async (current) => ({ ...(await trashContentAction(id, current)), lockVersion: null }));
    const result = anyway ? await run() : await flushThen(run);
    if (result?.error) router.refresh();
    else if (result) post.close();
    return result;
  };

  /** Goes on with one side of the conflict. Nothing happens to the post before both are in its history. */
  const choose = async (side: Side) => {
    const answer = post.choose(side);
    const saved = saveNow(async (value, unsaved) => {
      try {
        return await answer(value, unsaved);
      } catch (error) {
        tellRequestFailure(error, SAVE_TOAST);
        return "retry";
      }
    });
    setChoosing(true);
    await saved;
    setChoosing(false);
  };

  return {
    status: autosave.status,
    conflict: question !== null,
    /** What both changed, for as long as nobody chose. */
    question,
    held,
    /** A choice is on its way. */
    choosing,
    choose,
    refused: signIn.refused,
    version,
    savedAt,
    flush,
    flushThen,
    move,
    trash,
    /** Null when the previous one is still running. */
    saveVersion: () => saveNow((value, unsaved) => save(value, unsaved, "manual")),
  };
}
