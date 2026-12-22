import { MAX_SLUG_LENGTH, isValidSlug } from "@repo/cms";

// Whether a post can go live at a slug, and what happens to an address that
// was someone else's. Drafts may hold any slug, and two may hold the same
// one; this tells the admin before they publish. Pure.

export const SLUG_FORMAT = "Slugs use lowercase letters, numbers and single dashes, like set-up-obs.";

export interface SlugUse {
  title: string;
  /**
   * taken: live there or scheduled for it, so publishing has to wait for another slug.
   * moved: used to live there, and its old links would open this post instead.
   * draft: only another draft with the same slug.
   */
  kind: "taken" | "moved" | "draft";
}

interface SlugHolder {
  id: string;
  title: string;
}

/** Who else has the slug of post `id`, from the post live at it, the drafts that hold it and the post that moved away. */
export function slugUse(
  id: string,
  live: SlugHolder | null,
  drafts: readonly (SlugHolder & { status: string })[],
  moved: SlugHolder | null = null,
): SlugUse | null {
  // Live there itself: a draft that wants the same slug can't hold up its updates.
  if (live?.id === id) return null;
  if (live) return { title: live.title, kind: "taken" };
  const others = drafts.filter((draft) => draft.id !== id);
  const scheduled = others.find((draft) => draft.status === "scheduled");
  if (scheduled) return { title: scheduled.title, kind: "taken" };
  if (moved && moved.id !== id) return { title: moved.title, kind: "moved" };
  return others[0] ? { title: others[0].title, kind: "draft" } : null;
}

export function slugInUse(title: string): string {
  return `Already used by "${title.trim() || "Untitled"}". You can keep writing, but pick another slug before you publish.`;
}

/** What publishing here does to another post, or null. Doesn't stop anyone. */
export function slugNote(use: SlugUse | null): string | null {
  if (!use || use.kind === "taken") return null;
  const title = use.title.trim() || "Untitled";
  return use.kind === "moved"
    ? `"${title}" used to live here. If you publish, its old links will open this post instead.`
    : `Another post, "${title}", has this slug too. Only one of the two can go live with it.`;
}

/** What is wrong with a slug on its own, or null. */
export function slugProblem(slug: string): string | null {
  const trimmed = slug.trim();
  if (isValidSlug(trimmed)) return null;
  if (trimmed.length > MAX_SLUG_LENGTH)
    return `${trimmed.length} of ${MAX_SLUG_LENGTH} characters. Shorten it before you publish.`;
  return `${SLUG_FORMAT} Fix it before you publish.`;
}
