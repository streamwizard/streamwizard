import type { ContentStatus } from "@repo/cms";
import type { ContentType } from "@/lib/cms/draft";
import { CONTENT_TYPE_LABELS } from "@/lib/cms/content-types";

// Which posts link to a post, and what taking it down does to them. Pure.

export interface LinkingPost {
  id: string;
  type: ContentType;
  title: string;
  status: ContentStatus;
  /** live: a link readers can follow now. draft: only its working copy has the link. related: no link, only a card under the post. */
  place: "live" | "draft" | "related";
}

export interface LinkedFrom {
  /** The post is on the site, so taking it down breaks the links to it. */
  live: boolean;
  /** Links on the site first, then drafts, then Related. */
  posts: LinkingPost[];
  /** Our own pages that link to it by hand: "the Cloud OBS page". */
  pinned: string[];
}

interface LinkedFromRow {
  content_id: string;
  type: ContentType;
  title: string;
  status: ContentStatus;
  live_link: boolean;
  draft_link: boolean;
}

const PLACES = ["live", "draft", "related"] as const;

/** One entry per post, by the strongest thing it does. */
export function linkingPosts(rows: readonly LinkedFromRow[]): LinkingPost[] {
  return rows
    .map(({ content_id, type, title, status, live_link, draft_link }) => ({
      id: content_id,
      type,
      title: title.trim() || CONTENT_TYPE_LABELS[type].untitled,
      status,
      place: live_link ? ("live" as const) : draft_link ? ("draft" as const) : ("related" as const),
    }))
    .sort((a, b) => PLACES.indexOf(a.place) - PLACES.indexOf(b.place));
}

/** "Guide, live": what the list says next to a title. */
export function linkingPostHint({ type, status, place }: LinkingPost): string {
  const { name } = CONTENT_TYPE_LABELS[type];
  if (place === "related") return `${name}, under Related`;
  if (place === "live") return `${name}, live`;
  // A live post can have a link in its draft that isn't on the site yet.
  return status === "published" ? `${name}, in unpublished changes` : `${name}, ${status}`;
}

/** Whether readers will run into a dead link once the post is off the site. */
export function breaksLinks({ live, posts, pinned }: LinkedFrom): boolean {
  return live && (pinned.length > 0 || posts.some((post) => post.place === "live"));
}

/** What the take-down dialogs say, a line each. Empty when nothing links to the post. */
export function takeDownNotes({ live, posts, pinned }: LinkedFrom): string[] {
  const count = (place: LinkingPost["place"]) => posts.filter((post) => post.place === place).length;
  const [fromLive, drafts, related] = PLACES.map(count) as [number, number, number];
  const notes: string[] = [];
  if (fromLive > 0) {
    const stops = fromLive === 1 ? "That link stops working." : "Those links stop working.";
    const link = fromLive === 1 ? "1 live post links to this one." : `${fromLive} live posts link to this one.`;
    notes.push(live ? `${link} ${stops}` : link);
  }
  if (live && pinned.length > 0) {
    notes.push(`Linked by hand from ${pinned.join(" and ")}. Those links stop working until someone changes the code.`);
  }
  if (drafts > 0) notes.push(drafts === 1 ? "1 draft links to it." : `${drafts} drafts link to it.`);
  if (related > 0) {
    const shows = related === 1 ? "1 post has it under Related." : `${related} posts have it under Related.`;
    notes.push(live ? `${shows} It just drops out there.` : shows);
  }
  return notes;
}
