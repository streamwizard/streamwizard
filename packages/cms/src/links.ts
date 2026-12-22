import { CONTENT_TYPE_IDS, type ContentType } from "./content-types";
import { type Doc, type DocNode, walk } from "./doc";
import { inlineTextParts } from "./inline-text";
import { CONTENT_BASE_PATHS } from "./paths";

// The links in a stored body, and which post an address belongs to. Pure:
// whether a post lives there is up to whoever asks the database.

export interface LinkRun {
  href: string;
  text: string;
  /** Index of its first text node in the container. */
  start: number;
}

function linkHref(node: DocNode): string | null {
  const link = node.type === "text" ? node.marks?.find((mark) => mark.type === "link") : undefined;
  return typeof link?.attrs?.href === "string" && link.attrs.href ? link.attrs.href : null;
}

/** The links of a paragraph or heading. Consecutive text nodes with the same href are one link on the page. */
export function linkRuns(container: DocNode): LinkRun[] {
  const runs: LinkRun[] = [];
  let previous: string | null = null;
  container.content?.forEach((child, index) => {
    const href = linkHref(child);
    if (href && href === previous) runs.at(-1)!.text += child.text ?? "";
    else if (href) runs.push({ href, text: child.text ?? "", start: index });
    previous = href;
  });
  return runs;
}

export interface DocLink {
  href: string;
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
    for (const { href, text, start } of linkRuns(node))
      links.push({ href, text, inField: false, path: [...path, start], node: "text" });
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
