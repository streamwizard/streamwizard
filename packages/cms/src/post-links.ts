import { hrefAt, linkAddress, linkKey, type PostLink } from "./links";

// The post ids in links. Every function here takes any value with bodies in it
// (a body, a whole draft, what a save stores) and gives the same value back
// when it changes nothing. Pure.

function isLinkMark(value: object): value is { type: "link"; attrs: PostLink } {
  if (!("type" in value) || value.type !== "link" || !("attrs" in value)) return false;
  return typeof (value.attrs as Partial<PostLink> | null)?.href === "string";
}

function mapLinks<T>(value: T, change: (link: PostLink) => PostLink): T {
  if (typeof value !== "object" || value === null) return value;
  if (isLinkMark(value)) {
    const link = change(value.attrs);
    if (link.href === value.attrs.href && link.postId === value.attrs.postId) return value;
    return { ...value, attrs: link.postId ? { href: link.href, postId: link.postId } : { href: link.href } };
  }
  if (Array.isArray(value)) {
    const items = value.map((item: unknown) => mapLinks(item, change));
    return items.some((item, index) => item !== value[index]) ? (items as T) : value;
  }
  const entries = Object.entries(value).map(([name, part]) => [name, mapLinks(part, change)] as const);
  const changed = entries.filter(([name, part]) => part !== (value as Record<string, unknown>)[name]);
  return changed.length > 0 ? { ...value, ...Object.fromEntries(changed) } : value;
}

function linksIn(value: unknown): PostLink[] {
  const links: PostLink[] = [];
  mapLinks(value, (link) => {
    links.push(link);
    return link;
  });
  return links;
}

/** The id each link gets, by linkKey. A link that isn't in here goes without. */
export function withPostIds<T>(value: T, links: Readonly<Record<string, { postId?: string }>>): T {
  return mapLinks(value, (link) => ({ href: link.href, postId: links[linkKey(link)]?.postId }));
}

/**
 * Two versions without the ids that only one of them has: a save fills those
 * in, so they aren't a change. A link that went from one post to another is.
 */
export function withoutNewPostIds<T>(a: T, b: T): [T, T] {
  const links = [...linksIn(a), ...linksIn(b)];
  if (!links.some((link) => link.postId)) return [a, b];
  const bare = new Set(links.filter((link) => !link.postId).map((link) => link.href));
  const forget = (link: PostLink) => (bare.has(link.href) ? { href: link.href } : link);
  return [mapLinks(a, forget), mapLinks(b, forget)];
}

/**
 * A text somebody else wrote, with only the ids `known` had already: a link
 * can't say one address and go to another post. Without `known`: none.
 */
export function withKnownPostIds<T>(value: T, known: unknown): T {
  const ids = new Map<string, string[]>();
  for (const { href, postId } of linksIn(known)) if (postId) ids.set(href, [...(ids.get(href) ?? []), postId]);
  return mapLinks(value, ({ href, postId }) => {
    const had = ids.get(href);
    return { href, postId: had?.find((id) => id === postId) ?? had?.[0] };
  });
}

/** Our own post a link goes to by its id. Null for a link without one, or to another site. */
function linkedPost({ href, postId }: PostLink, siteHost: string | null): string | null {
  const address = postId ? linkAddress(href) : null;
  return address && (address.host === null || address.host === siteHost) ? postId! : null;
}

/** Every post `value` links to by its id, once. */
export function linkedPostIds(value: unknown, siteHost: string | null): string[] {
  return [...new Set(linksIn(value).flatMap((link) => linkedPost(link, siteHost) ?? []))];
}

/**
 * The links with an id at the path that post lives at now. The site, ?query and
 * #heading stay. A post that isn't in `paths` isn't live: that link keeps the
 * address it was stored with.
 */
export function withPostPaths<T>(value: T, paths: ReadonlyMap<string, string>, siteHost: string | null): T {
  return mapLinks(value, (link) => {
    const path = paths.get(linkedPost(link, siteHost) ?? "");
    return path ? { ...link, href: hrefAt(link.href, path) } : link;
  });
}
