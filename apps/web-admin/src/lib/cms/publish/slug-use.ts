import { MAX_SLUG_LENGTH, isValidSlug } from "@repo/cms";

// Whether a post can go live at a slug. Drafts may hold any slug, and two may
// hold the same one; this tells the admin before they publish. Pure.

export const SLUG_FORMAT = "Slugs use lowercase letters, numbers and single dashes, like set-up-obs.";

export interface SlugUse {
  title: string;
  /** Live there or scheduled for it: publishing has to wait for another slug. Otherwise it's only another draft. */
  blocks: boolean;
}

interface SlugHolder {
  id: string;
  title: string;
}

/** Who else has the slug of post `id`, from the post live at it and the drafts that hold it. */
export function slugUse(
  id: string,
  live: SlugHolder | null,
  drafts: readonly (SlugHolder & { status: string })[],
): SlugUse | null {
  // Live there itself: a draft that wants the same slug can't hold up its updates.
  if (live?.id === id) return null;
  if (live) return { title: live.title, blocks: true };
  const others = drafts.filter((draft) => draft.id !== id);
  const scheduled = others.find((draft) => draft.status === "scheduled");
  if (scheduled) return { title: scheduled.title, blocks: true };
  return others[0] ? { title: others[0].title, blocks: false } : null;
}

export function slugInUse(title: string): string {
  return `Already used by "${title.trim() || "Untitled"}". You can keep writing, but pick another slug before you publish.`;
}

/** What is wrong with a slug on its own, or null. */
export function slugProblem(slug: string): string | null {
  const trimmed = slug.trim();
  if (isValidSlug(trimmed)) return null;
  if (trimmed.length > MAX_SLUG_LENGTH)
    return `${trimmed.length} of ${MAX_SLUG_LENGTH} characters. Shorten it before you publish.`;
  return `${SLUG_FORMAT} Fix it before you publish.`;
}
