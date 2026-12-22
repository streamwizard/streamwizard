import { emptyDraft, type ContentDraft } from "@/lib/cms/draft";

/**
 * The working copy parked in this browser, so a crash, a closed tab or a
 * spell offline doesn't take the writing with it. Autosave still owns the
 * real save; this is only what is in flight between keystroke and server.
 */
export interface StoredContentDraft {
  contentId: string;
  /** Of this envelope, not of the body document. Anything else is ignored. */
  version: 1;
  /** The lock version the browser last saw. Publishing raises it too, so it only judges copies without a base. */
  lockVersion: number;
  /**
   * The server's draft_saved_at for the text this copy builds on: another one
   * there now means the post was saved since. Null when it had never been
   * saved. Copies from before this was stored don't have it.
   */
  baseSavedAt?: string | null;
  /** By this computer's clock, which can be wrong: to show and to sort, never to decide with. */
  savedAt: string;
  draft: ContentDraft;
}

/** A copy and where it is stored. */
export interface LocalDraft {
  key: string;
  stored: StoredContentDraft;
}

const KEY_PREFIX = "cms-draft:";
const VERSION = 1;

/** localStorage is roughly 5MB per origin; a post has no business near that. */
const MAX_DRAFT_CHARS = 2_000_000;

/** Where one editor keeps its copy: two tabs with the same post each have their own. */
export function newLocalDraftKey(contentId: string): string {
  return `${KEY_PREFIX}${contentId}:${crypto.randomUUID()}`;
}

/** Parses a stored draft, returning null for anything that isn't one for this post. */
export function parseLocalDraft(raw: string | null, contentId: string): StoredContentDraft | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    const stored = parsed as StoredContentDraft;
    if (stored.version !== VERSION || stored.contentId !== contentId) return null;
    if (typeof stored.savedAt !== "string" || typeof stored.lockVersion !== "number") return null;
    if (typeof stored.draft !== "object" || stored.draft === null) return null;
    // A copy from before a field existed gets that field empty.
    return { ...stored, draft: { ...emptyDraft(), ...stored.draft } };
  } catch {
    return null;
  }
}

/** Every copy of this post in this browser, the newest first. */
export function readLocalDrafts(contentId: string): LocalDraft[] {
  if (typeof window === "undefined") return [];
  const found: LocalDraft[] = [];
  try {
    const storage = window.localStorage;
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index);
      // Without an editor's id: from before each tab had its own copy.
      if (key !== `${KEY_PREFIX}${contentId}` && !key?.startsWith(`${KEY_PREFIX}${contentId}:`)) continue;
      const stored = parseLocalDraft(storage.getItem(key), contentId);
      if (stored) found.push({ key, stored });
    }
  } catch {
    return [];
  }
  return found.sort((a, b) => b.stored.savedAt.localeCompare(a.stored.savedAt));
}

/** Whether the copy is stored now. */
export function writeLocalDraft(key: string, copy: Omit<StoredContentDraft, "version" | "savedAt">): boolean {
  if (typeof window === "undefined") return false;

  const payload = JSON.stringify({
    ...copy,
    version: VERSION,
    savedAt: new Date().toISOString(),
  } satisfies StoredContentDraft);

  // A post too big to store is better off with no local copy than with a write
  // that throws on every keystroke and leaves half of one behind.
  if (payload.length > MAX_DRAFT_CHARS) {
    clearLocalDraft(key);
    return false;
  }

  try {
    window.localStorage.setItem(key, payload);
    return true;
  } catch {
    clearLocalDraft(key);
    return false;
  }
}

export function clearLocalDraft(key: string) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(key);
  } catch {
    // A browser that won't let us remove it won't let us write it either.
  }
}

/**
 * Whether the post was saved again after this copy was made. Restoring the
 * copy then replaces work it doesn't have. For a copy without a base a publish
 * counts as well: better a warning too many.
 */
export function isDraftBehind(
  stored: StoredContentDraft,
  server: { savedAt: string | null; lockVersion: number },
): boolean {
  if (stored.baseSavedAt === undefined) return stored.lockVersion !== server.lockVersion;
  return stored.baseSavedAt !== server.savedAt;
}
