"use client";

import { useCallback, useEffect, useState } from "react";
import { unstable_isUnrecognizedActionError, useRouter } from "next/navigation";
import { toast } from "sonner";
import { saveDraftAction, trashContentAction } from "@/actions/cms/content";
import { useAutosave } from "@/hooks/use-autosave";
import { useSignInProblem } from "@/hooks/use-sign-in-problem";
import { useSignInRetry } from "@/hooks/use-sign-in-retry";
import { tellRequestFailure } from "@/lib/actions/guard-request";
import type { ContentDraft, ContentType, DraftSaveKind } from "@/lib/cms/draft";
import type { LeftOut } from "@/lib/cms/editor/left-out";
import type { LocalCopy } from "@/lib/cms/editor/local-copy";
import type { MoveResult } from "@/lib/cms/editor/move";
import { createPostSaves, type PostSavesHandlers, type PostVersion } from "@/lib/cms/editor/post-saves";
import type { SaveOutcome } from "@/lib/save-chain";

/** One toast for saving, however often it fails. */
const SAVE_TOAST = "save-draft";

interface OpenPost {
  id: string;
  type: ContentType;
  draft: ContentDraft;
  /** The post's versions as the page has them. A refresh can bring newer ones. */
  page: PostVersion;
  copy: LocalCopy;
  readOnly: boolean;
  onLeftOut: (saved: ContentDraft, leftOut: LeftOut) => void;
}

/**
 * Everything an open post sends to the server, in one queue: autosave, "Save
 * version", publishing and its relatives, the trash, and the last save when
 * the editor closes. Also what the editor shows about it.
 */
export function usePostSaves({ id, type, draft, page, copy, readOnly, onLeftOut }: OpenPost) {
  const router = useRouter();
  const signIn = useSignInProblem();
  const [conflict, setConflict] = useState(false);
  // The lock version this editor holds. The side-by-side preview compares what it shows with it.
  const [version, setVersion] = useState(page.lockVersion);
  // When the last save here changed the content. The page's own time is from when it was rendered.
  const [savedAt, setSavedAt] = useState<string | null>(null);

  const handlers: PostSavesHandlers = {
    send: (request, kept) => signIn.watch(kept, () => saveDraftAction({ id, type, ...request })),
    onSaved: (saved, result, moved) => {
      toast.dismiss(SAVE_TOAST);
      setSavedAt(result.savedAt);
      if (result.leftOut) onLeftOut(saved, result.leftOut);
      if (result.removed > 0) toast.warning("Some pasted content isn't supported here and was left out when saving.");
      // Published, scheduled or taken down by someone else: show where the post is now.
      if (moved) router.refresh();
    },
    onVersion: setVersion,
    onConflict: () => setConflict(true),
    onRefused: (message, final, kind) => {
      // The status line says that autosave goes on trying. The rest needs the admin.
      if (final || kind !== "autosave") toast.error(message, { id: SAVE_TOAST });
    },
  };
  const [post] = useState(() => createPostSaves({ opened: page, copy, ...handlers }));
  useEffect(() => post.update(handlers));

  const save = async (value: ContentDraft, unsaved: boolean, kind: DraftSaveKind): Promise<SaveOutcome> => {
    if (readOnly) return false;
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
    (value, unsaved) => {
      if (!readOnly) post.park(value, unsaved);
    },
  );
  const { flush, flushThen, saveNow, hasUnsaved, park } = autosave;

  const { lockVersion, contentVersion } = page;
  useEffect(() => post.follow({ lockVersion, contentVersion }), [post, lockVersion, contentVersion]);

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
    async <R extends MoveResult>(action: (lockVersion: number) => Promise<R>): Promise<R | null> => {
      const result = await flushThen(() => post.move(action));
      // Refused, often because the post was moved in the meantime: show where it is now.
      if (result?.error) router.refresh();
      return result;
    },
    [flushThen, post, router],
  );

  /** Null when the last changes couldn't be saved, unless `anyway`. */
  const trash = async (anyway: boolean) => {
    const run = () => post.move(async (current) => ({ ...(await trashContentAction(id, current)), lockVersion: null }));
    const result = anyway ? await run() : await flushThen(run);
    if (result?.error) router.refresh();
    else if (result) post.close();
    return result;
  };

  return {
    status: autosave.status,
    conflict,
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
