import { contentPath, type ContentType } from "@repo/cms";
import { blockingProblems, type ReadinessItem } from "@repo/cms/publish/readiness";

// Pure helpers for the publish actions: what to tell the admin when the
// server-side check finds something, and where a post lives on the site.

/** Null when nothing blocks publishing, else one toast-sized sentence. */
export function blockingMessage(items: ReadinessItem[]): string | null {
  const [first, ...rest] = blockingProblems(items);
  if (first === undefined) return null;
  return `${first}${rest.length > 0 ? ` Plus ${rest.length} more on the Checks tab.` : ""}`;
}

/** The post's public URL, or null when this environment has no site URL. */
export function publicContentUrl(siteUrl: string | undefined, type: ContentType, slug: string): string | null {
  if (!siteUrl) return null;
  try {
    return new URL(contentPath(type, slug), siteUrl).toString();
  } catch {
    return null;
  }
}

/** What "Update" does to the live page, which moves when the draft has a new slug. */
export function updateNote(path: string, livePath: string | null): string {
  if (!livePath || livePath === path) return `The saved draft replaces what's on ${path} now.`;
  return `The saved draft replaces what's on ${livePath} now, and the page moves to ${path}. The old address redirects there.`;
}
