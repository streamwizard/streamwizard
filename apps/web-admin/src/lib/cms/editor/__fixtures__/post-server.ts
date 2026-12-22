import { emptyDraft, type ContentDraft } from "@/lib/cms/draft";
import type { PostVersion, SaveRequest } from "@/lib/cms/editor/post-saves";
import type { SaveDraftResult } from "@/lib/cms/save-draft";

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

/** One post, with the checks cms_save_draft does (supabase/tests/database/cms_content_version.test.sql). */
export function postServer() {
  let post = { title: "", contentVersion: 0, lockVersion: 0, editor: "", number: 0 };
  const landed: string[] = [];
  const versions: string[] = [];

  const store = (title: string, editor: string, number: number) => {
    const contentVersion = post.contentVersion + (title === post.title ? 0 : 1);
    post = { title, contentVersion, lockVersion: post.lockVersion + 1, editor, number };
  };
  return {
    save: ({ draft, kind, contentVersion, editorId, saveNumber }: SaveRequest): SaveDraftResult => {
      const refused = post.editor === editorId ? saveNumber <= post.number : contentVersion !== post.contentVersion;
      if (refused) return { ...ANSWER, error: "Someone else saved this post.", conflict: true, final: true };
      if (kind !== "autosave") versions.push(`${kind} ${kind === "restore" ? post.title : draft.title}`);
      store(draft.title, editorId, saveNumber);
      landed.push(draft.title);
      return {
        ...ANSWER,
        lockVersion: post.lockVersion,
        contentVersion: post.contentVersion,
        savedAt: String(post.contentVersion),
      };
    },
    /** Publish, schedule and the like: checked on the lock version, and the text stays as it is. */
    move: async (lockVersion: number): Promise<{ error: string | null; lockVersion: number | null }> => {
      if (lockVersion !== post.lockVersion) return { error: "Someone else changed this post.", lockVersion: null };
      post = { ...post, lockVersion: lockVersion + 1 };
      return { error: null, lockVersion: post.lockVersion };
    },
    someoneSaves: (title: string) => store(title, "someone else", 1),
    someoneMovesIt: () => {
      post = { ...post, lockVersion: post.lockVersion + 1 };
    },
    title: () => post.title,
    page: (): PostVersion => ({ lockVersion: post.lockVersion, contentVersion: post.contentVersion }),
    /** The texts that were stored, and the versions that were kept, in order. */
    landed,
    versions,
  };
}

export const draftOf = (title: string): ContentDraft => ({ ...emptyDraft(), title });
