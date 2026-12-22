import {
  CONTENT_TYPES,
  asContentType,
  authorPath,
  contentIndexPath,
  contentPath,
  fitsShareCard,
  migrateDoc,
  type ContentType,
  type Doc,
  type ProfileLink,
} from "@repo/cms";
import { focusPointOf, objectPosition } from "@repo/cms/focus-point";
import type { ArticleData } from "@/components/public/cms/cms-article";
import { toChallengeSummary, toChallengeView, type ChallengeSummary } from "./challenge";
import type { AssetRecord } from "./images";

// Pure: a published row (cms_content_published) and the taxonomy it points
// at, turned into what the article, the cards, the metadata and the JSON-LD
// need. URLs come in as functions so this file has no env and no I/O.

export interface PublishedAsset extends AssetRecord {
  mimeType: string | null;
  alt: string | null;
  decorative: boolean;
  /** CSS object-position, for where the image is cropped. */
  position: string;
}

/** The columns of cms_content_published a detail page reads. */
export interface PublishedRow {
  content_id: string;
  type: string;
  slug: string;
  title: string;
  excerpt: string | null;
  summary: string | null;
  cover: unknown;
  og_image: unknown;
  body: unknown;
  sections: unknown;
  assets: unknown;
  word_count: number;
  reading_time_minutes: number;
  seo_title: string | null;
  seo_description: string | null;
  canonical_url: string | null;
  noindex: boolean;
  difficulty: string | null;
  estimated_minutes: number | null;
  prerequisites: unknown;
  /** Challenges only. Optional: a row cached before the column was read has none. */
  challenge?: unknown;
  author_ids: string[];
  category_ids: string[];
  tag_ids: string[];
  related_ids: string[];
  primary_category_id: string | null;
  is_featured: boolean;
  pinned_rank: number | null;
  first_published_at: string;
  content_updated_at: string;
}

/** What the article itself shows of a row. The rest is for the head, the JSON-LD and the lists. */
export type ArticleRow = Pick<
  PublishedRow,
  | "content_id"
  | "type"
  | "title"
  | "summary"
  | "cover"
  | "body"
  | "sections"
  | "assets"
  | "reading_time_minutes"
  | "difficulty"
  | "estimated_minutes"
  | "prerequisites"
  | "challenge"
  | "author_ids"
  | "category_ids"
  | "tag_ids"
  | "related_ids"
  | "primary_category_id"
  | "first_published_at"
  | "content_updated_at"
>;

/** The columns a card reads. */
export type PublishedCardRow = Pick<
  PublishedRow,
  | "content_id"
  | "type"
  | "slug"
  | "title"
  | "excerpt"
  | "cover"
  | "assets"
  | "reading_time_minutes"
  | "difficulty"
  | "estimated_minutes"
  | "prerequisites"
  | "challenge"
  | "author_ids"
  | "category_ids"
  | "tag_ids"
  | "primary_category_id"
  | "is_featured"
  | "pinned_rank"
  | "first_published_at"
  | "content_updated_at"
>;

/** A card row on an author's or category's page, with what decides whether that page has something for search engines. */
export type ListedRow = PublishedCardRow & Pick<PublishedRow, "noindex" | "canonical_url">;

/** Whether search engines may list a post under our address. One with its canonical elsewhere isn't ours to list. */
export function isListable(row: Pick<PublishedRow, "noindex" | "canonical_url">): boolean {
  return !row.noindex && !row.canonical_url;
}

export interface PublicAuthor {
  id: string;
  slug: string;
  /** Slugs their page had before. A deleted author has none here. */
  oldSlugs?: string[];
  name: string;
  roleTitle: string | null;
  avatarKey: string | null;
  /** CSS object-position of the avatar. A list cached before images had a focus point has none. */
  avatarPosition?: string;
  /** What only their own page shows. A deleted author has none, and no page. */
  profile?: { bio: string | null; links: ProfileLink[] };
}

/** A category or tag as the index filters and the cards use it. */
export interface Term {
  slug: string;
  name: string;
}

export interface PublicCategory extends Term {
  /** What only its own page shows. A draft's preview goes without. */
  description?: string | null;
  /** Slugs its page had before. */
  oldSlugs?: string[];
}

export interface PublicTaxonomy {
  authors: Record<string, PublicAuthor>;
  categories: Record<string, PublicCategory>;
  tags: Record<string, { slug: string; name: string }>;
}

export interface ContentCard {
  id: string;
  type: ContentType;
  path: string;
  title: string;
  excerpt: string | null;
  cover: ArticleData["cover"];
  /** The primary category. */
  category: Term | null;
  /** Every category, primary first. */
  categories: Term[];
  tags: Term[];
  authors: string[];
  readingMinutes: number;
  difficulty: ArticleData["difficulty"];
  /** Guides only. */
  estimatedMinutes: number | null;
  /** Guides only. */
  prerequisiteCount: number;
  /** Challenges only. */
  challenge: ChallengeSummary | null;
  featured: boolean;
  pinnedRank: number | null;
  publishedAt: string;
}

/** What the index page and the breadcrumbs call each type. */
export const CONTENT_SECTION_NAMES: Record<ContentType, string> = {
  blog: "Blog",
  guide: "Guides",
  challenge: "Minecraft challenges",
};

export const DIFFICULTY_LABELS = { beginner: "Beginner", intermediate: "Intermediate", advanced: "Advanced" } as const;
export type Difficulty = keyof typeof DIFFICULTY_LABELS;

/** "12 Oct 2026" on cards, "12 October 2026" on the article. UTC so server and client agree. */
export const SHORT_DATE = new Intl.DateTimeFormat("en", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
export const LONG_DATE = new Intl.DateTimeFormat("en", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

type ImageUrl = (key: string) => string;

const DIFFICULTIES = new Set(Object.keys(DIFFICULTY_LABELS));

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const asDoc = (value: unknown): Doc => migrateDoc(value).doc;

const asDifficulty = (value: string | null): ArticleData["difficulty"] =>
  value && DIFFICULTIES.has(value) ? (value as ArticleData["difficulty"]) : null;

/** The assets map cms_publish stored: { [assetId]: { key, width, height, alt, decorative, focus_x, focus_y } }. */
export function publishedAssets(value: unknown): Map<string, PublishedAsset> {
  const assets = new Map<string, PublishedAsset>();
  if (!isRecord(value)) return assets;
  for (const [id, raw] of Object.entries(value)) {
    if (!isRecord(raw) || typeof raw.key !== "string") continue;
    assets.set(id, {
      key: raw.key,
      width: typeof raw.width === "number" ? raw.width : null,
      height: typeof raw.height === "number" ? raw.height : null,
      mimeType: typeof raw.mime_type === "string" ? raw.mime_type : null,
      alt: typeof raw.alt === "string" ? raw.alt : null,
      decorative: raw.decorative === true,
      position: objectPosition(focusPointOf(raw)),
    });
  }
  return assets;
}

/** The asset a { asset_id } column (cover, og_image) points at, if it was published with the post. */
function referencedAsset(value: unknown, assets: Map<string, PublishedAsset>): PublishedAsset | null {
  if (!isRecord(value) || typeof value.asset_id !== "string") return null;
  return assets.get(value.asset_id) ?? null;
}

function coverImage(row: Pick<PublishedRow, "cover" | "assets">, imageUrl: ImageUrl) {
  const asset = referencedAsset(row.cover, publishedAssets(row.assets));
  if (!asset) return null;
  return {
    src: imageUrl(asset.key),
    width: asset.width,
    height: asset.height,
    alt: asset.decorative ? "" : (asset.alt ?? ""),
    position: asset.position,
  };
}

/**
 * The post's primary category. Posts saved before the editor filled it in have
 * none stored; theirs is the first category, the one the article leads with.
 */
export function primaryCategoryId(row: Pick<PublishedRow, "category_ids" | "primary_category_id">): string | null {
  // `?.`: a list cached before the card read this column doesn't have it.
  return row.primary_category_id ?? row.category_ids?.[0] ?? null;
}

/** Categories with the primary one first. */
function categoryTerms(row: Pick<PublishedRow, "category_ids" | "primary_category_id">, taxonomy: PublicTaxonomy): Term[] {
  // `?? []`: a list cached before the card read these columns doesn't have them.
  const all = row.category_ids ?? [];
  const ids = row.primary_category_id
    ? [row.primary_category_id, ...all.filter((id) => id !== row.primary_category_id)]
    : all;
  return ids.flatMap((id) => {
    const category = taxonomy.categories[id];
    return category ? [{ slug: category.slug, name: category.name }] : [];
  });
}

/** Everything but the related posts, which take a read of their own: see buildArticle (article.ts). */
export function toArticle(
  row: ArticleRow,
  taxonomy: PublicTaxonomy,
  imageUrl: ImageUrl,
): Omit<ArticleData, "related"> {
  const type = asContentType(row.type);
  const { hasSections, hasChallengeBlocks } = CONTENT_TYPES[type];
  const sections = hasSections && Array.isArray(row.sections) ? row.sections : [];
  const prerequisites = Array.isArray(row.prerequisites) ? row.prerequisites : [];
  const body = asDoc(row.body);
  return {
    type,
    title: row.title,
    summary: row.summary,
    cover: coverImage(row, imageUrl),
    authors: row.author_ids.flatMap((id) => {
      const author = taxonomy.authors[id];
      return author
        ? [
            {
              name: author.name,
              roleTitle: author.roleTitle,
              avatarUrl: author.avatarKey ? imageUrl(author.avatarKey) : null,
              avatarPosition: author.avatarPosition,
              path: author.profile ? authorPath(author.slug) : null,
            },
          ]
        : [];
    }),
    categories: categoryTerms(row, taxonomy),
    tags: row.tag_ids.flatMap((id) => (taxonomy.tags[id] ? [taxonomy.tags[id].name] : [])),
    readingMinutes: row.reading_time_minutes,
    publishedAt: row.first_published_at,
    updatedAt: row.content_updated_at,
    difficulty: hasSections ? asDifficulty(row.difficulty) : null,
    estimatedMinutes: hasSections ? row.estimated_minutes : null,
    prerequisites: hasSections
      ? prerequisites.flatMap((item) => (isRecord(item) && typeof item.text === "string" ? [item.text] : []))
      : [],
    body,
    sections: sections.flatMap((section) =>
      isRecord(section)
        ? [
            {
              title: typeof section.title === "string" ? section.title : "",
              anchor: typeof section.anchor === "string" ? section.anchor : null,
              body: asDoc(section.body),
            },
          ]
        : [],
    ),
    challenge: hasChallengeBlocks ? toChallengeView(row.challenge ?? {}, body) : null,
  };
}

export function toCard(row: PublishedCardRow, taxonomy: PublicTaxonomy, imageUrl: ImageUrl): ContentCard {
  const type = asContentType(row.type);
  const { hasSections, hasChallengeBlocks } = CONTENT_TYPES[type];
  const categories = categoryTerms(row, taxonomy);
  return {
    id: row.content_id,
    type,
    path: contentPath(type, row.slug),
    title: row.title,
    excerpt: row.excerpt,
    cover: coverImage(row, imageUrl),
    category: categories[0] ?? null,
    categories,
    tags: (row.tag_ids ?? []).flatMap((id) => (taxonomy.tags[id] ? [taxonomy.tags[id]] : [])),
    authors: row.author_ids.flatMap((id) => (taxonomy.authors[id] ? [taxonomy.authors[id].name] : [])),
    readingMinutes: row.reading_time_minutes,
    difficulty: hasSections ? asDifficulty(row.difficulty) : null,
    estimatedMinutes: hasSections ? (row.estimated_minutes ?? null) : null,
    prerequisiteCount: hasSections && Array.isArray(row.prerequisites) ? row.prerequisites.length : 0,
    challenge: hasChallengeBlocks ? toChallengeSummary(row.challenge ?? {}) : null,
    featured: row.is_featured === true,
    pinnedRank: row.pinned_rank ?? null,
    publishedAt: row.first_published_at,
  };
}

/** Cards in the order the ids were given (related posts are hand-ordered). Missing ones are skipped. */
export function inOrder<T extends { id: string }>(ids: string[], items: T[]): T[] {
  const byId = new Map(items.map((item) => [item.id, item]));
  return ids.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
}

type TopicFields = Pick<PublishedCardRow, "content_id" | "type" | "primary_category_id" | "category_ids" | "tag_ids" | "first_published_at">;

/**
 * Posts and guides that share a topic with `row`, best match first: the same
 * primary category counts most, then each shared tag, then each shared
 * category. Nothing in common means not related. Ties go to the same type,
 * then the newest.
 */
export function relatedByTopic<T extends TopicFields>(row: TopicFields, candidates: T[], skip: string[] = []): T[] {
  const skipped = new Set([row.content_id, ...skip]);
  const tags = new Set(row.tag_ids ?? []);
  const categories = new Set(row.category_ids ?? []);
  const primary = primaryCategoryId(row);
  const scored = candidates.flatMap((candidate) => {
    if (skipped.has(candidate.content_id)) return [];
    let score = 0;
    if (primary && primaryCategoryId(candidate) === primary) score += 3;
    for (const id of candidate.tag_ids ?? []) if (tags.has(id)) score += 2;
    for (const id of candidate.category_ids ?? []) if (categories.has(id)) score += 1;
    return score > 0 ? [{ candidate, score, sameType: candidate.type === row.type }] : [];
  });
  scored.sort(
    (a, b) =>
      b.score - a.score ||
      Number(b.sameType) - Number(a.sameType) ||
      (b.candidate.first_published_at ?? "").localeCompare(a.candidate.first_published_at ?? ""),
  );
  return scored.map((entry) => entry.candidate);
}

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
