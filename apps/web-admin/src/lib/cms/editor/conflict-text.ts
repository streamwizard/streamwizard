import { CONTENT_TYPES } from "@repo/cms";
import type { ContentType } from "@/lib/cms/draft";
import type { Clash, DraftField } from "@/lib/cms/editor/merge-drafts";
import type { Side } from "@/lib/cms/editor/post-saves";
import { formatLocalTime } from "@/lib/local-time";
import type { TheirVersion } from "@/types/cms";

// What the editor says when two people save the same post. The other one can
// also be the same admin, in another tab. Pure.

/** Editing it here would drop what this version can't read. */
export const NEWER = "This post was made with a newer version of the editor. Reload the page to edit it.";

type Other = Pick<TheirVersion, "by" | "own">;

const FIELD_NAMES: Record<Exclude<DraftField, "body">, string> = {
  title: "the title",
  slug: "the address",
  excerpt: "the excerpt",
  summary: "the summary",
  coverAssetId: "the cover image",
  seoTitle: "the SEO title",
  seoDescription: "the meta description",
  ogAssetId: "the social image",
  canonicalUrl: "the canonical URL",
  noindex: "whether search engines can find it",
  primaryCategoryId: "the primary category",
  isFeatured: "whether it's featured",
  pinnedRank: "the pin position",
  commentsEnabled: "whether it has comments",
  difficulty: "the difficulty",
  estimatedMinutes: "the time to complete",
  prerequisites: "the prerequisites",
  authorIds: "the authors",
  categoryIds: "the categories",
  tagIds: "the tags",
  relatedIds: "the related posts",
};

/** The most things to name. After that the comparison says it better. */
const MOST_NAMED = 4;
const LIST = new Intl.ListFormat("en-GB", { type: "conjunction" });

const nameOf = ({ by }: Other) => by ?? "Someone else";
const sectionName = (title: string) => (title.trim() ? `the section “${title.trim()}”` : "an untitled section");

/** "at 14:32" today, "on 20 Oct, 09:05" before that. */
function savedWhen(savedAt: string | null, now: number): string {
  if (!savedAt) return "";
  const today = formatLocalTime(savedAt, "date", { now }) === formatLocalTime(new Date(now), "date", { now });
  return today ? ` at ${formatLocalTime(savedAt, "clock", { now })}` : ` on ${formatLocalTime(savedAt, "short", { now })}`;
}

export function conflictTitle(theirs: Other & Pick<TheirVersion, "savedAt">, now = Date.now()): string {
  const when = savedWhen(theirs.savedAt, now);
  return theirs.own ? `You saved this post in another tab${when}.` : `${nameOf(theirs)} saved this post${when} while you were editing.`;
}

/** What both changed, a sentence each for the ways that can happen. */
export function clashSentences(type: ContentType, clashes: readonly Clash[], theirs: Other): string[] {
  const changed = clashes.flatMap((clash) => {
    if (clash.kind === "order") return ["the order of the sections"];
    if (clash.kind === "section") return clash.how === "changed" ? [sectionName(clash.title)] : [];
    if (clash.field === "body") return [CONTENT_TYPES[type].hasSections ? "the introduction" : "the text"];
    return [FIELD_NAMES[clash.field]];
  });
  const named = changed.length > MOST_NAMED ? [...changed.slice(0, MOST_NAMED - 1), `${changed.length - MOST_NAMED + 1} more things`] : changed;
  const [me, them] = theirs.own ? ["This tab", "the other tab"] : ["You", theirs.by ?? "they"];
  const Them = theirs.own ? "The other tab" : nameOf(theirs);
  return [
    ...(named.length > 0 ? [`${theirs.own ? "Both tabs" : "You both"} changed ${LIST.format(named)}.`] : []),
    ...clashes.flatMap((clash) => {
      if (clash.kind !== "section" || clash.how === "changed") return [];
      const section = sectionName(clash.title);
      return clash.how === "removed by me"
        ? [`${me} removed ${section}, and ${them} changed it.`]
        : [`${Them} removed ${section}, and ${theirs.own ? "this tab" : "you"} changed it.`];
    }),
  ];
}

/** Where the text of this editor is while nobody chose yet. */
export function safetyText(kept: boolean): string {
  return kept
    ? "Your version is safe in this browser and nothing has been overwritten."
    : "Nothing has been overwritten, but this browser couldn't store your version. Keep this tab open until you choose.";
}

export const sideLabels = ({ own }: Other): Record<Side, string> =>
  own ? { mine: "Keep this tab's", theirs: "Use the other tab's" } : { mine: "Keep mine", theirs: "Use theirs" };

/** After both sets of changes went into one text. */
export function mergedText(theirs: Other): string {
  return theirs.own
    ? "You also saved this post in another tab. The changes from both tabs are in."
    : `${nameOf(theirs)} also saved this post. Your changes and theirs are both in.`;
}

/** Publishing and the like stop when the text turns out to have someone else's changes in it. */
export function mergedFirstText(theirs: Other): string {
  const whose = theirs.own ? "The changes from your other tab" : `${nameOf(theirs)}'s changes`;
  return `${whose} were just added. Check them, then try again.`;
}

export function choseText(side: Side, theirs: Other): string {
  if (theirs.own)
    return side === "mine"
      ? "You kept this tab's version. The other one is under Revisions."
      : "You're using the other tab's version. This tab's is under Revisions.";
  return side === "mine"
    ? `You kept your version. ${nameOf(theirs)}'s is under Revisions.`
    : `You're using ${theirs.by ? `${theirs.by}'s` : "their"} version. Yours is under Revisions.`;
}
