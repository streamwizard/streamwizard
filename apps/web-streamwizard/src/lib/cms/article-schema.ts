import { CONTENT_TYPES, asContentType, authorPath, contentIndexPath, contentPath, fitsShareCard } from "@repo/cms";
import {
  CONTENT_SECTION_NAMES,
  categoryTerms,
  publishedAssets,
  referencedAsset,
  type ImageUrl,
  type PublicAuthor,
  type PublicTaxonomy,
  type PublishedAsset,
  type PublishedRow,
} from "./published";

// Pure: what a published row says to search engines and link previews. The
// title, the share image and the JSON-LD.

/** Title, description and canonical for generateMetadata. */
export function articleMeta(row: PublishedRow, absoluteUrl: (path: string) => string) {
  const path = contentPath(asContentType(row.type), row.slug);
  return {
    title: row.seo_title?.trim() || row.title,
    description: row.seo_description?.trim() || row.excerpt?.trim() || row.summary?.trim() || undefined,
    canonical: row.canonical_url || absoluteUrl(path),
    noindex: row.noindex,
    path,
  };
}

/** The image a share card or JSON-LD should use: the OG upload, else the cover. */
export function shareImage(row: Pick<PublishedRow, "og_image" | "cover" | "assets">): PublishedAsset | null {
  const assets = publishedAssets(row.assets);
  return referencedAsset(row.og_image, assets) ?? referencedAsset(row.cover, assets);
}

/**
 * The image uploaded for link previews, and whether it can be one. next/og
 * can't draw every type (see fitsShareCard); those get the generated card.
 */
export function socialUpload(
  row: Pick<PublishedRow, "og_image" | "assets">,
): { key: string; position: string; fits: boolean } | null {
  const upload = referencedAsset(row.og_image, publishedAssets(row.assets));
  if (!upload) return null;
  const { key, position, mimeType } = upload;
  return { key, position, fits: mimeType !== null && fitsShareCard(mimeType) };
}

/** An author as a Person, the same one on their page and on their posts. */
export function authorPerson(author: PublicAuthor, absoluteUrl: (path: string) => string): Record<string, unknown> {
  const url = author.profile ? absoluteUrl(authorPath(author.slug)) : null;
  const sameAs = author.profile?.links.map((link) => link.url) ?? [];
  return {
    "@type": "Person",
    ...(url ? { "@id": `${url}#person`, url } : {}),
    name: author.name,
    ...(sameAs.length ? { sameAs } : {}),
  };
}

const PROFICIENCY: Record<string, string> = { beginner: "Beginner", advanced: "Expert" };

/**
 * What the list says a type is: BlogPosting, TechArticle. The summary is the
 * description: it is the answer-first text the page leads with, so the
 * schema and the page say the same thing.
 */
export function articleSchema(
  row: PublishedRow,
  taxonomy: PublicTaxonomy,
  urls: { absoluteUrl: (path: string) => string; imageUrl: ImageUrl },
): Record<string, unknown> {
  const meta = articleMeta(row, urls.absoluteUrl);
  const url = urls.absoluteUrl(meta.path);
  const image = shareImage(row);
  const { hasSections, schemaOrg } = CONTENT_TYPES[asContentType(row.type)];
  const categories = categoryTerms(row, taxonomy).map((term) => term.name);
  const tags = row.tag_ids.flatMap((id) => (taxonomy.tags[id] ? [taxonomy.tags[id].name] : []));
  return {
    "@context": "https://schema.org",
    "@type": schemaOrg,
    "@id": `${url}#article`,
    headline: row.title.slice(0, 110),
    description: row.summary?.trim() || meta.description,
    url,
    mainEntityOfPage: url,
    inLanguage: "en",
    datePublished: row.first_published_at,
    dateModified: row.content_updated_at,
    ...(image ? { image: [urls.imageUrl(image.key)] } : {}),
    author: row.author_ids.flatMap((id) => {
      const author = taxonomy.authors[id];
      return author
        ? [authorPerson(author, urls.absoluteUrl)]
        : [];
    }),
    publisher: { "@id": urls.absoluteUrl("/#organization") },
    isPartOf: { "@id": urls.absoluteUrl("/#website") },
    ...(categories[0] ? { articleSection: categories[0] } : {}),
    ...(tags.length ? { keywords: tags.join(", ") } : {}),
    wordCount: row.word_count,
    ...(hasSections && row.difficulty && PROFICIENCY[row.difficulty]
      ? { proficiencyLevel: PROFICIENCY[row.difficulty] }
      : {}),
    ...(hasSections && row.estimated_minutes ? { timeRequired: `PT${row.estimated_minutes}M` } : {}),
  };
}

/** Home > Blog (or Guides, or Minecraft challenges) > the post. */
export function articleBreadcrumbSchema(
  row: Pick<PublishedRow, "type" | "slug" | "title">,
  absoluteUrl: (path: string) => string,
): Record<string, unknown> {
  const type = asContentType(row.type);
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "Home", item: absoluteUrl("/") },
      {
        "@type": "ListItem",
        position: 2,
        name: CONTENT_SECTION_NAMES[type],
        item: absoluteUrl(contentIndexPath(type)),
      },
      { "@type": "ListItem", position: 3, name: row.title, item: absoluteUrl(contentPath(type, row.slug)) },
    ],
  };
}
