import { CONTENT_TYPES, contentPath, isValidSlug, linkAddress, type ContentType } from "@repo/cms";
import { reportError } from "@repo/sentry";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { listCmsLiveSlugs, listCmsOldSlugHolders, listCmsSlugHolders } from "@repo/supabase/queries/cms/links";
import { getCmsSlugRedirect } from "@repo/supabase/queries/cms/published";
import type { LinkCheck, LinkTarget, OffSiteReason } from "@/lib/cms/publish/link-check";
import { siteHost } from "@/lib/cms/publish/site-host";

// Server-only: what the public site answers at the address of a post, in the
// site's own order (loadPost in web-streamwizard's content-detail.tsx): the
// post live at the slug, else the redirect to where it lives now, else a 404.
// For a 404 it also looks up whose address that is.

/** Slugs travel in the request's URL, so a long list goes in parts. */
const SLUGS_PER_QUERY = 50;

interface Holder {
  slug: string;
  title: string;
  status: string;
  deleted_at: string | null;
}

async function inParts<T>(
  slugs: string[],
  query: (part: string[]) => PromiseLike<{ data: T[] | null; error: unknown }>,
): Promise<T[]> {
  const parts = Array.from({ length: Math.ceil(slugs.length / SLUGS_PER_QUERY) }, (_, index) =>
    slugs.slice(index * SLUGS_PER_QUERY, (index + 1) * SLUGS_PER_QUERY),
  );
  const answers = await Promise.all(
    parts.map(async (part) => {
      const { data, error } = await query(part);
      if (error) throw error;
      return data ?? [];
    }),
  );
  return answers.flat();
}

// The holder closest to being live explains the link best.
const REASONS: OffSiteReason[] = ["renamed", "scheduled", "draft", "archived", "trashed"];

function offSiteReason(holder: Holder): OffSiteReason {
  if (holder.deleted_at) return "trashed";
  if (holder.status === "published") return "renamed";
  return holder.status as "draft" | "scheduled" | "archived";
}

async function targetsOfType(type: ContentType, slugs: string[]): Promise<Map<string, LinkTarget>> {
  const targets = new Map<string, LinkTarget>();
  for (const slug of slugs) targets.set(slug, { state: "missing", path: contentPath(type, slug) });
  const valid = slugs.filter(isValidSlug);
  const live = await inParts(valid, (part) => listCmsLiveSlugs(supabaseAdmin, type, part));
  for (const { slug } of live) targets.set(slug, { state: "live", path: contentPath(type, slug) });

  const rest = valid.filter((slug) => targets.get(slug)?.state !== "live");
  const [holders, old] = await Promise.all([
    inParts(rest, (part) => listCmsSlugHolders(supabaseAdmin, type, part)),
    inParts(rest, (part) => listCmsOldSlugHolders(supabaseAdmin, type, part)),
  ]);
  await Promise.all(
    rest.map(async (slug) => {
      const path = contentPath(type, slug);
      const moved = old.find((redirect) => redirect.slug === slug);
      if (moved) {
        const { data: current, error } = await getCmsSlugRedirect(supabaseAdmin, type, slug);
        if (error) throw error;
        if (current?.type === type) {
          targets.set(slug, { state: "moved", path, title: title(moved.post), to: contentPath(type, current.slug) });
          return;
        }
      }
      const [holder] = [...holders.filter((one) => one.slug === slug), ...(moved ? [{ slug, ...moved.post }] : [])]
        .map((one) => ({ title: title(one), reason: offSiteReason(one) }))
        .sort((a, b) => REASONS.indexOf(a.reason) - REASONS.indexOf(b.reason));
      if (holder) targets.set(slug, { state: "off", path, ...holder });
    }),
  );
  return targets;
}

function title(post: { title: string }): string {
  return post.title.trim() || "Untitled";
}

/** What each link gets a visitor, for the links that go to a post on our own site. The rest is left out. */
export async function loadLinkTargets(hrefs: readonly string[]): Promise<Record<string, LinkTarget>> {
  const host = siteHost();
  const ours = hrefs.flatMap((href) => {
    const address = linkAddress(href);
    return address && (address.host === null || address.host === host) ? [{ href, ...address }] : [];
  });
  const found = await Promise.all(
    CONTENT_TYPES.map(async (type) => {
      const links = ours.filter((link) => link.type === type);
      const targets = await targetsOfType(type, [...new Set(links.map((link) => link.slug))]);
      return links.map((link) => [link.href, targets.get(link.slug)!] as const);
    }),
  );
  return Object.fromEntries(found.flat());
}

/** loadLinkTargets for the publish checks: a failed lookup is reported and doesn't stop anyone from publishing. */
export async function checkLinks(hrefs: readonly string[]): Promise<LinkCheck> {
  try {
    return await loadLinkTargets(hrefs);
  } catch (error) {
    reportError(error, "cms.check-links");
    return null;
  }
}
