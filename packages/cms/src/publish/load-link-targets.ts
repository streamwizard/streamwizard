import type { SupabaseClient } from "@supabase/supabase-js";
import { listCmsLinkedPosts, listCmsLiveSlugs, listCmsOldSlugHolders, listCmsSlugHolders } from "@repo/supabase/queries/cms/links";
import { getCmsSlugRedirect } from "@repo/supabase/queries/cms/published";
import type { Database } from "@repo/supabase/types/supabase";
import { asContentType, CONTENT_TYPE_IDS, type ContentType } from "../content-types";
import { linkAddress, readLinkKey } from "../links";
import { contentPath } from "../paths";
import { isValidSlug } from "../slug";
import { inParts } from "./in-parts";
import type { LinkTarget, OffSiteReason } from "./link-check";

// Server-only: what the public site answers at the address of a post, in the
// site's own order (article.ts and content-detail.tsx in web-streamwizard): the
// post the link has the id of when that is live, else the post live at the
// slug, else the redirect to where it lives now, else a 404. For a 404 it also
// looks up whose address that is.

type DBClient = SupabaseClient<Database>;

interface Holder {
  id: string;
  slug: string;
  title: string;
  status: string;
  deleted_at: string | null;
}

// The holder closest to being live explains the link best.
const REASONS: OffSiteReason[] = ["renamed", "scheduled", "draft", "archived", "trashed"];

function offSiteReason(holder: Pick<Holder, "status" | "deleted_at">): OffSiteReason {
  if (holder.deleted_at) return "trashed";
  if (holder.status === "published") return "renamed";
  return holder.status as "draft" | "scheduled" | "archived";
}

async function targetsOfType(client: DBClient, type: ContentType, slugs: string[]): Promise<Map<string, LinkTarget>> {
  const targets = new Map<string, LinkTarget>();
  for (const slug of slugs) targets.set(slug, { state: "missing", path: contentPath(type, slug) });
  const valid = slugs.filter(isValidSlug);
  const live = await inParts(valid, (part) => listCmsLiveSlugs(client, type, part));
  for (const { slug, content_id } of live)
    targets.set(slug, { state: "live", path: contentPath(type, slug), postId: content_id });

  const rest = valid.filter((slug) => targets.get(slug)?.state !== "live");
  const [holders, old] = await Promise.all([
    inParts(rest, (part) => listCmsSlugHolders(client, type, part)),
    inParts(rest, (part) => listCmsOldSlugHolders(client, type, part)),
  ]);
  await Promise.all(
    rest.map(async (slug) => {
      const path = contentPath(type, slug);
      const moved = old.find((redirect) => redirect.slug === slug);
      if (moved) {
        const { data: current, error } = await getCmsSlugRedirect(client, type, slug);
        if (error) throw error;
        if (current?.type === type) {
          const to = contentPath(type, current.slug);
          targets.set(slug, { state: "moved", path, postId: moved.post.id, title: title(moved.post), to });
          return;
        }
      }
      const [holder, other] = [...holders.filter((one) => one.slug === slug), ...(moved ? [{ slug, ...moved.post }] : [])]
        .map((one) => ({ postId: one.id, title: title(one), reason: offSiteReason(one) }))
        .sort((a, b) => REASONS.indexOf(a.reason) - REASONS.indexOf(b.reason));
      if (!holder) return;
      const isSure = !other || other.postId === holder.postId || (other.reason === "trashed" && holder.reason !== "trashed");
      targets.set(slug, { state: "off", path, ...holder, postId: isSure ? holder.postId : undefined });
    }),
  );
  return targets;
}

function title(post: { title: string }): string {
  return post.title.trim() || "Untitled";
}

/** Where the post itself is, for a link that has its id. */
async function targetsOfPosts(client: DBClient, ids: string[]): Promise<Map<string, LinkTarget>> {
  const posts = await inParts(ids, (part) => listCmsLinkedPosts(client, part));
  return new Map(
    posts.map((post) => {
      const path = contentPath(asContentType(post.type), post.published?.slug ?? post.slug);
      const target: LinkTarget = post.published
        ? { state: "live", path, postId: post.id }
        : { state: "off", path, postId: post.id, title: title(post), reason: offSiteReason(post) };
      return [post.id, target];
    }),
  );
}

/** A post that isn't live gives its link the page at the stored address, when there is one. */
function targetOf(post: LinkTarget | undefined, address: LinkTarget): LinkTarget {
  if (!post) return address;
  return address.state === "live" || address.state === "moved" ? { ...address, postId: post.postId } : post;
}

/**
 * What each link gets a visitor, for the links that go to a post on our own
 * site. Takes and answers by linkKey. The rest is left out. Without `siteHost` ("example.com") only links
 * like "/guides/setup" count as ours, no full addresses.
 */
export async function loadLinkTargets(
  client: DBClient,
  siteHost: string | null,
  keys: readonly string[],
): Promise<Record<string, LinkTarget>> {
  const ours = keys.flatMap((key) => {
    const { href, postId } = readLinkKey(key);
    const address = linkAddress(href);
    return address && (address.host === null || address.host === siteHost) ? [{ key, postId, ...address }] : [];
  });
  const posts = await targetsOfPosts(client, [...new Set(ours.flatMap(({ postId }) => postId ?? []))]);
  const postOf = ({ postId }: (typeof ours)[number]) => (postId ? posts.get(postId) : undefined);
  const live = ours.flatMap((link) => {
    const post = postOf(link);
    return post?.state === "live" ? [[link.key, post] as const] : [];
  });
  const found = await Promise.all(
    CONTENT_TYPE_IDS.map(async (type) => {
      const links = ours.filter((link) => link.type === type && postOf(link)?.state !== "live");
      const targets = await targetsOfType(client, type, [...new Set(links.map((link) => link.slug))]);
      return links.map((link) => [link.key, targetOf(postOf(link), targets.get(link.slug)!)] as const);
    }),
  );
  return Object.fromEntries([...live, ...found.flat()]);
}
