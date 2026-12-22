import type { ContentType } from "./content-types";

// Guides our own pages and docs link to by hand. Nothing in the database knows
// about those links, so taking one of these guides down asks here. A guide that
// was renamed since stays on the list under its old slug, which redirects.

type PinnedPlace = "cloud-obs" | "docs";

interface PinnedGuide {
  slug: string;
  /** The link's text on the Cloud OBS page. */
  title: string;
  linkedFrom: readonly PinnedPlace[];
}

/** Add a guide here when you link to it from a page or the docs; a test compares the docs with this list. */
export const PINNED_GUIDES: readonly PinnedGuide[] = [
  {
    slug: "srt-vs-srtla-vs-rtmp",
    title: "SRT vs SRTLA vs RTMP for IRL streaming on Twitch",
    linkedFrom: ["cloud-obs", "docs"],
  },
  {
    slug: "keep-irl-stream-live-when-signal-drops",
    title: "Keep your IRL stream live when your phone loses signal",
    linkedFrom: ["cloud-obs", "docs"],
  },
  {
    slug: "irl-streaming-mobile-data-usage",
    title: "How much data does IRL streaming use per hour?",
    linkedFrom: ["cloud-obs", "docs"],
  },
];

const PLACE_NAMES: Record<PinnedPlace, string> = { "cloud-obs": "the Cloud OBS page", docs: "the docs" };

/** Where a post with these addresses (its slug and its old ones) is linked by hand: "the docs". */
export function pinnedPlaces(type: ContentType, slugs: readonly string[]): string[] {
  if (type !== "guide") return [];
  const places = PINNED_GUIDES.filter((guide) => slugs.includes(guide.slug)).flatMap((guide) => guide.linkedFrom);
  return [...new Set(places)].map((place) => PLACE_NAMES[place]);
}
