import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound, permanentRedirect } from "next/navigation";
import { CONTENT_TYPES, asContentType, contentPath, isValidSlug, type ContentType } from "@repo/cms";
import type { ContentProps } from "@repo/posthog";
import { JsonLd } from "@/components/public/seo/json-ld";
import { buildArticle } from "@/lib/cms/article";
import { challengeSchema } from "@/lib/cms/challenge-schema";
import { cmsImageUrl, imageResolver } from "@/lib/cms/images";
import { getCurrentSlug, getPublicTaxonomy, getPublishedPost } from "@/lib/cms/public";
import { articleBreadcrumbSchema, articleMeta, articleSchema } from "@/lib/cms/article-schema";
import { primaryCategoryId, type PublicTaxonomy, type PublishedRow } from "@/lib/cms/published";
import { absoluteUrl } from "@/lib/seo/seo";
import { ContentArticle } from "./content-article";
import { ContentTracker } from "./content-tracker";
import { ReaderComments } from "./reader-comments/reader-comments";

// /blog/[slug], /guides/[slug] and /minecraft-challenges/[slug]. A slug that used to belong to a post
// redirects (308) to where it lives now; anything else that isn't live is a
// 404, archived posts included.

type Params = Promise<{ slug: string }>;

/** The live post at this URL, a redirect to its new one, or a 404. */
async function loadPost(type: ContentType, slug: string): Promise<PublishedRow> {
  if (!isValidSlug(slug)) notFound();
  const row = await getPublishedPost(type, slug);
  if (row) return row;
  const current = await getCurrentSlug(type, slug);
  if (current && current !== slug) permanentRedirect(contentPath(type, current));
  notFound();
}

// What the head says when there's no live post here. A not-found.tsx below
// the root can't set metadata, so the page does it. `robots: null` for the
// same reason as in app/not-found.tsx: Next adds its own noindex on a 404.
export const NOT_FOUND_METADATA: Metadata = { title: "Page not found", robots: null };

export async function contentMetadata(type: ContentType, params: Params): Promise<Metadata> {
  const { slug } = await params;
  if (!isValidSlug(slug)) return NOT_FOUND_METADATA;
  const row = await getPublishedPost(type, slug);
  if (!row) return NOT_FOUND_METADATA;
  const meta = articleMeta(row, absoluteUrl);
  return {
    title: meta.title,
    description: meta.description,
    alternates: { canonical: meta.canonical },
    ...(meta.noindex ? { robots: { index: false, follow: true } } : {}),
  };
}

function trackingProps(row: PublishedRow, taxonomy: PublicTaxonomy): ContentProps {
  const slugsOf = (ids: string[], from: Record<string, { slug: string }>) =>
    ids.flatMap((id) => (from[id] ? [from[id].slug] : []));
  const difficulty = row.difficulty as ContentProps["difficulty"];
  const primary = primaryCategoryId(row);
  const type = asContentType(row.type);
  return {
    content_type: type,
    content_id: row.content_id,
    slug: row.slug,
    category: primary ? (taxonomy.categories[primary]?.slug ?? null) : null,
    categories: slugsOf(row.category_ids, taxonomy.categories),
    tags: slugsOf(row.tag_ids, taxonomy.tags),
    authors: slugsOf(row.author_ids, taxonomy.authors),
    reading_time_minutes: row.reading_time_minutes,
    word_count: row.word_count,
    difficulty: CONTENT_TYPES[type].hasSections ? (difficulty ?? null) : null,
  };
}

export async function ContentDetail({ type, params }: { type: ContentType; params: Params }) {
  const { slug } = await params;
  const row = await loadPost(type, slug);
  const taxonomy = await getPublicTaxonomy();
  const { article, assets, release } = await buildArticle(row, taxonomy);
  const challenge = article.challenge;
  const host = ((await headers()).get("host") ?? "streamwizard.org").replace(/:\d+$/, "");
  const urls = { absoluteUrl, imageUrl: cmsImageUrl };

  return (
    <div className="bg-background text-foreground">
      <JsonLd
        schema={challenge ? challengeSchema(row, challenge, release, urls) : articleSchema(row, taxonomy, urls)}
      />
      <JsonLd schema={articleBreadcrumbSchema(row, absoluteUrl)} />
      <ContentArticle
        data={article}
        resolveImage={imageResolver(assets)}
        parentHost={host}
        release={release}
      />
      <ReaderComments contentId={row.content_id} type={type} slug={row.slug} />
      <ContentTracker content={trackingProps(row, taxonomy)} />
    </div>
  );
}
