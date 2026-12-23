import { isGuid } from "@repo/schemas/ids";
import { CONTENT_TYPE_IDS, type ContentType } from "./content-types";
import { type Doc, type DocNode, walk } from "./doc";
import { inlineTextParts } from "./inline-text";
import { CONTENT_BASE_PATHS } from "./paths";

// The links in a stored body, and which post an address belongs to. Pure:
// whether a post lives there is up to whoever asks the database.

export interface PostLink {
  href: string;
  /** The post it goes to, wherever that lives now. Only links to our own posts have one, once a save filled it in. */
  postId?: string;
}

/** One link, as a string to look it up by. */
export function linkKey({ href, postId }: PostLink): string {
  return postId ? `${postId} ${href}` : href;
}

export function readLinkKey(key: string): PostLink {
  const [postId, ...rest] = key.split(" ");
  return rest.length > 0 && isGuid(postId) ? { postId, href: rest.join(" ") } : { href: key };
}

/** The link with another path. The site, ?query and #heading stay. */
export function hrefAt(href: string, path: string): string {
  return href.replace(/^(https?:\/\/[^/]+)?[^?#]*/i, `$1${path}`);
}

export interface LinkRun extends PostLink {
  text: string;
  /** Index of its first text node in the container. */
  start: number;
}

function linkOf(node: DocNode): PostLink | null {
  const { href, postId } = (node.type === "text" && node.marks?.find((mark) => mark.type === "link")?.attrs) || {};
  if (typeof href !== "string" || !href) return null;
  return typeof postId === "string" && postId ? { href, postId } : { href };
}

/** The links of a paragraph or heading. Consecutive text nodes with the same link are one link on the page. */
export function linkRuns(container: DocNode): LinkRun[] {
  const runs: LinkRun[] = [];
  let previous: string | null = null;
  container.content?.forEach((child, index) => {
    const link = linkOf(child);
    const key = link && linkKey(link);
    if (link && key === previous) runs.at(-1)!.text += child.text ?? "";
    else if (link) runs.push({ ...link, text: child.text ?? "", start: index });
    previous = key;
  });
  return runs;
}

export interface DocLink extends PostLink {
  text: string;
  /** Typed into a challenge block's field as [text](href), so it isn't a link mark. */
  inField: boolean;
  /** Where its text starts, as child indexes from the root. For one in a field: the block. */
  path: number[];
  /** The type of the node at `path`. */
  node: string;
}

function fieldLinks(value: unknown): Pick<DocLink, "href" | "text">[] {
  if (typeof value === "string") {
    return inlineTextParts(value).flatMap(({ href, text }) => (href ? [{ href, text }] : []));
  }
  if (typeof value !== "object" || value === null) return [];
  return Object.values(value).flatMap(fieldLinks);
}

/** Every link in a body, in reading order. */
export function docLinks(doc: Doc): DocLink[] {
  const links: DocLink[] = [];
  walk(doc, (node, path) => {
    for (const { start, ...link } of linkRuns(node))
      links.push({ ...link, inField: false, path: [...path, start], node: "text" });
    if (node.type.startsWith("challenge"))
      links.push(...fieldLinks(node.attrs).map((link) => ({ ...link, inField: true, path, node: node.type })));
  });
  return links;
}

export interface LinkAddress {
  /** Null for a link like "/guides/setup", which is always ours. */
  host: string | null;
  type: ContentType;
  /** As written: isValidSlug decides whether a post can live there. */
  slug: string;
}

/** The post a link points at by its address, on whatever site it is. Null for anything that isn't under a post's path. */
export function linkAddress(href: string): LinkAddress | null {
  let url: URL;
  let path: string;
  try {
    url = new URL(href, "https://relative.invalid");
    path = decodeURIComponent(url.pathname);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  for (const type of CONTENT_TYPE_IDS) {
    const base = `${CONTENT_BASE_PATHS[type]}/`;
    if (!path.startsWith(base)) continue;
    const slug = path.slice(base.length).replace(/\/$/, "");
    if (!slug || slug.includes("/")) return null;
    return { host: /^https?:/i.test(href) ? url.host : null, type, slug };
  }
  return null;
}
