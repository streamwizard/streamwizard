import { CONTENT_TYPES, type ContentType } from "../content-types";
import type { ContentDraft } from "../draft/content-draft";
import { docLinks, linkAddress, linkKey, type DocLink } from "../links";
import { contentPath } from "../paths";
import { textsOf } from "./place";
import type { ReadinessItem } from "./readiness";

// What the publish checks say about links to our own posts. Pure: what lives
// at each address comes from load-link-targets.ts.

/** Why a post doesn't answer at an address of its own. "renamed": it is live, but its new slug isn't yet. */
export type OffSiteReason = "draft" | "scheduled" | "archived" | "trashed" | "renamed";

/** What a visitor who follows a link to one of our posts gets. */
export type LinkTarget = {
  /** Without query and anchor. For a post the link has the id of: where it lives now, or will. */
  path: string;
  /** The post the link is about: the id a save stores in it. Left out when that can't be told. */
  postId?: string;
} & (
  | { state: "live" }
  /** An old address: the site redirects to `to`. */
  | { state: "moved"; title: string; to: string }
  | { state: "off"; title: string; reason: OffSiteReason }
  | { state: "missing" }
);

/** Per linkKey of a link in the draft. Null: the lookup failed. */
export type LinkCheck = Record<string, LinkTarget> | null;

export type LinkCode = "links_unchecked" | "link_moved" | "link_off_site" | "link_missing";

type DraftLink = DocLink & { section?: number };

function draftLinks(type: ContentType, draft: Pick<ContentDraft, "body" | "sections">): DraftLink[] {
  return textsOf(draft, CONTENT_TYPES[type].hasSections).flatMap(({ doc, section }) =>
    docLinks(doc).map((link) => ({ ...link, section })),
  );
}

/** The links to look up, as linkKeys: every one that could go to a post, once. */
export function linksToCheck(type: ContentType, draft: Pick<ContentDraft, "body" | "sections">): string[] {
  const links = draftLinks(type, draft).filter((link) => linkAddress(link.href) !== null);
  return [...new Set(links.map(linkKey))];
}

const OFF_SITE: Record<OffSiteReason, string> = {
  draft: "is still a draft",
  scheduled: "is scheduled but not live yet",
  archived: "is archived",
  trashed: "is in the trash",
  renamed: "isn't at that address until its changes are published",
};

const MAX_LABEL = 60;

function describe(link: DraftLink, target: LinkTarget): Omit<ReadinessItem, "place"> | null {
  const text = link.text.trim();
  const label = text.length > MAX_LABEL ? `${text.slice(0, MAX_LABEL).trimEnd()}…` : text;
  const subject = label ? `The link "${label}"` : "A link";
  switch (target.state) {
    case "live":
      return null;
    case "moved":
      return {
        code: "link_moved",
        severity: "warning",
        message: `${subject} uses an old address of "${target.title}". It still works, but update it.`,
        // A link inside a challenge block is part of its text, so that one is changed there.
        update: link.inField ? undefined : { from: link.href, to: target.to + (/[?#].*$/.exec(link.href)?.[0] ?? "") },
      };
    case "off":
      return {
        code: "link_off_site",
        severity: "warning",
        message: `${subject} goes to "${target.title}", which ${OFF_SITE[target.reason]}. Readers get a missing page.`,
      };
    case "missing":
      return {
        code: "link_missing",
        severity: "error",
        message: `${subject} goes to a post that doesn't exist: ${target.path}. Change the link or remove it.`,
      };
  }
}

export function linkFindings(type: ContentType, draft: ContentDraft, check: LinkCheck): ReadinessItem[] {
  if (!check) {
    return linksToCheck(type, draft).length > 0
      ? [
          {
            code: "links_unchecked",
            severity: "warning",
            message: "Couldn't check the links to other posts. You can still publish.",
            place: null,
          },
        ]
      : [];
  }
  // A post may link to itself before it is live: publishing is what makes that link work.
  const own = contentPath(type, draft.slug.trim());
  const seen = new Set<string>();
  return draftLinks(type, draft).flatMap((link) => {
    const target = check[linkKey(link)];
    const key = `${link.section} ${linkKey(link)}`;
    if (!target || target.path === own || seen.has(key)) return [];
    seen.add(key);
    const finding = describe(link, target);
    const { section, path, node } = link;
    return finding ? [{ ...finding, place: { kind: "block", section, path, node } }] : [];
  });
}
