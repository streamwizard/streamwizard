import "server-only";
import { CONTENT_TYPE_IDS, type ContentType } from "@repo/cms";
import type { ArticleData } from "@/components/public/cms/cms-article";
import { getChallengeRelease, type ChallengeRelease } from "@/lib/minecraft/releases";
import { cmsImageUrl } from "./images";
import { listPostsById, listPublishedPosts } from "./public";
import {
  inOrder,
  publishedAssets,
  relatedByTopic,
  toArticle,
  toCard,
  type ArticleRow,
  type ContentCard,
  type PublicTaxonomy,
  type PublishedAsset,
  type PublishedCardRow,
} from "./published";

// The one place that puts a post's page together: the live page passes the
// published row, the draft preview the row its draft would publish (see
// draft-row.ts), so what an admin previews is what readers get.

const RELATED_COUNT = 3;

/** What goes under a post. "topic": hand-picked ones, then the closest matches of all these types. "newest": others of its own type. */
const RELATED_BY: Record<ContentType, "topic" | "newest"> = { blog: "topic", guide: "topic", challenge: "newest" };

export interface BuiltArticle {
  article: ArticleData;
  assets: Map<string, PublishedAsset>;
  /** The challenge's newest jar, for a challenge. */
  release: ChallengeRelease | null;
}

/** Hand-picked related posts first, then the closest topic matches to fill. */
async function relatedPosts(row: ArticleRow, taxonomy: PublicTaxonomy): Promise<ContentCard[]> {
  const byTopic = CONTENT_TYPE_IDS.filter((type) => RELATED_BY[type] === "topic");
  const [relatedRows, ...candidates] = await Promise.all([
    listPostsById(row.related_ids),
    ...byTopic.map(listPublishedPosts),
  ]);
  const card = (published: PublishedCardRow) => toCard(published, taxonomy, cmsImageUrl);
  return [
    ...inOrder(row.related_ids, relatedRows.map(card)),
    ...relatedByTopic(row, candidates.flat(), row.related_ids)
      .slice(0, RELATED_COUNT)
      .map(card),
  ].slice(0, RELATED_COUNT);
}

/** The others of its type, newest first. */
async function newestOthers(type: ContentType, row: ArticleRow, taxonomy: PublicTaxonomy): Promise<ContentCard[]> {
  const rows = await listPublishedPosts(type);
  return rows
    .filter((other) => other.content_id !== row.content_id)
    .slice(0, RELATED_COUNT)
    .map((other) => toCard(other, taxonomy, cmsImageUrl));
}

export async function buildArticle(row: ArticleRow, taxonomy: PublicTaxonomy): Promise<BuiltArticle> {
  const article = toArticle(row, taxonomy, cmsImageUrl);
  const { type, challenge } = article;
  const [related, release] = await Promise.all([
    RELATED_BY[type] === "newest" ? newestOthers(type, row, taxonomy) : relatedPosts(row, taxonomy),
    challenge?.releaseSlug ? getChallengeRelease(challenge.releaseSlug) : null,
  ]);
  return { article: { ...article, related }, assets: publishedAssets(row.assets), release };
}
