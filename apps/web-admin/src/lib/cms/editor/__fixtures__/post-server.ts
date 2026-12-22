import { emptyDraft, type ContentDraft } from "@/lib/cms/draft";
import type { PostPage, SaveRequest } from "@/lib/cms/editor/post-saves";
import { orderedJson } from "@/lib/cms/editor/same-draft";
import type { KeepBothRequest, SaveDraftResult } from "@/lib/cms/save-draft";
import type { TheirVersion } from "@/types/cms";

const ANSWER: SaveDraftResult = {
  error: null,
  conflict: false,
  final: false,
  lockVersion: null,
  contentVersion: null,
  savedAt: null,
  removed: 0,
  leftOut: null,
};
export const BUSY: SaveDraftResult = { ...ANSWER, error: "Couldn't save." };
export const REFUSED: SaveDraftResult = { ...ANSWER, error: "Too long.", final: true };
const IN_TRASH = { error: "That post is in the trash.", final: true, locked: "trash" } as const;

export const draftOf = (title: string): ContentDraft => ({ ...emptyDraft(), title });


/**
 * One post, with the checks and the history of cms_save_draft and cms_keep_both
 * (supabase/tests/database/cms_content_version.test.sql, cms_keep_both.test.sql).
 */
export function postServer(opened: ContentDraft = draftOf("")) {
  let post = { draft: opened, contentVersion: 0, lockVersion: 0, editor: "", number: 0, writer: "", inTrash: false };
  const landed: string[] = [];
  /** Every version in the history, the oldest first. */
  const history: { kind: string; draft: ContentDraft }[] = [];

  const savedAt = () => String(post.contentVersion);
  /** `writer` is who the text is credited to, so only a save that changes it counts. */
  const store = (draft: ContentDraft, editor: string, number: number, writer: string) => {
    const changed = orderedJson(draft) !== orderedJson(post.draft);
    post = {
      ...post,
      draft,
      contentVersion: post.contentVersion + (changed ? 1 : 0),
      lockVersion: post.lockVersion + 1,
      editor,
      number,
      writer: changed ? writer : post.writer,
    };
  };
  const theirs = (): TheirVersion => ({
    draft: structuredClone(post.draft),
    images: {},
    names: {},
    lockVersion: post.lockVersion,
    contentVersion: post.contentVersion,
    savedAt: savedAt(),
    by: post.writer === "Sam" ? "Sam" : null,
    own: post.writer === "me",
  });
  const keep = (kind: string, draft: ContentDraft) => {
    if (!history.some((version) => version.kind === "conflict" && orderedJson(version.draft) === orderedJson(draft))) history.push({ kind, draft });
  };

  return {
    save: ({ draft, kind, contentVersion, editorId, saveNumber }: SaveRequest): SaveDraftResult => {
      if (post.inTrash) return { ...ANSWER, ...IN_TRASH };
      const refused = post.editor === editorId ? saveNumber <= post.number : contentVersion !== post.contentVersion;
      if (refused) return { ...ANSWER, error: "Someone else saved this post.", conflict: true, final: true, theirs: theirs() };
      const replaced = post.draft;
      if (kind === "restore") history.push({ kind, draft: replaced });
      // Someone else's text is kept when it's replaced. "resolved" relies on what was kept before it.
      else if (kind !== "resolved" && post.writer === "Sam" && orderedJson(replaced) !== orderedJson(draft)) keep("autosave", replaced);
      if (kind === "manual") history.push({ kind, draft });
      store(draft, editorId, saveNumber, "me");
      landed.push(draft.title);
      return { ...ANSWER, lockVersion: post.lockVersion, contentVersion: post.contentVersion, savedAt: savedAt() };
    },
    keepBoth: ({ draft, contentVersion }: Pick<KeepBothRequest, "draft" | "contentVersion">) => {
      if (post.inTrash) return { ...IN_TRASH, theirs: null };
      if (contentVersion !== null && contentVersion !== post.contentVersion)
        return { error: "The post changed.", theirs: theirs(), final: true };
      keep("conflict", post.draft);
      if (orderedJson(draft) !== orderedJson(post.draft)) keep("conflict", draft);
      return { error: null, theirs: null, final: false };
    },
    /** Publish, schedule and the like: checked on the lock version, and the text stays as it is. */
    move: async (lockVersion: number): Promise<{ error: string | null; lockVersion: number | null }> => {
      if (lockVersion !== post.lockVersion) return { error: "Someone else changed this post.", lockVersion: null };
      post = { ...post, lockVersion: lockVersion + 1 };
      return { error: null, lockVersion: post.lockVersion };
    },
    /** Another title, or any other change to what is there. `own`: the same admin, in another tab. */
    someoneSaves: (next: string | ((draft: ContentDraft) => ContentDraft), own = false) =>
      store(typeof next === "string" ? { ...post.draft, title: next } : next(post.draft), "someone else", post.number + 1, own ? "me" : "Sam"),
    someoneMovesIt: () => {
      post = { ...post, lockVersion: post.lockVersion + 1 };
    },
    /** cms_trash raises the lock version. Restoring the post leaves it as it is. */
    trash: () => {
      post = { ...post, inTrash: true, lockVersion: post.lockVersion + 1 };
    },
    untrash: () => {
      post = { ...post, inTrash: false };
    },
    title: () => post.draft.title,
    draft: () => post.draft,
    page: (): PostPage => ({ lockVersion: post.lockVersion, contentVersion: post.contentVersion, inTrash: post.inTrash }),
    /** The titles that were stored, in order. */
    landed,
    history,
    /** The history as "kind title". */
    versions: () => history.map(({ kind, draft }) => `${kind} ${draft.title}`),
  };
}
