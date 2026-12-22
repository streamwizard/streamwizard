import { hashPreviewToken, isPreviewToken, previewState, toPgBytea, type PreviewState } from "@repo/cms/preview-token";
import { asContentType, migrateDoc } from "@repo/cms";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { selectCmsAssetsByIds } from "@repo/supabase/queries/cms/assets";
import { getCmsPreviewByHash } from "@repo/supabase/queries/cms/preview";
import type { ArticleData } from "@/components/public/cms/cms-article";
import type { ChallengeRelease } from "@/lib/minecraft/releases";
import { buildArticle } from "./article";
import { toPublishedRow, withDraftTaxonomy } from "./draft-row";
import { docAssetIds, type AssetRecord } from "./images";
import type { OpenedLink } from "./preview-opened";
import { getPublicTaxonomy } from "./public";

// Server-only. What /preview/[token] shows: the saved draft behind a valid
// link, read with the service role (anon can't see drafts at all).

export type PreviewResult =
  | { state: "missing" }
  | { state: Exclude<PreviewState, "active"> }
  | {
      state: "active";
      link: OpenedLink;
      contentId: string;
      /** On the site right now, in this version or an older one. */
      live: boolean;
      article: ArticleData;
      assets: Map<string, AssetRecord>;
      release: ChallengeRelease | null;
    };

type DraftContent = NonNullable<NonNullable<Awaited<ReturnType<typeof getCmsPreviewByHash>>["data"]>["content"]>;

export async function loadPreview(token: string): Promise<PreviewResult> {
  if (!isPreviewToken(token)) return { state: "missing" };
  const { data, error } = await getCmsPreviewByHash(supabaseAdmin, toPgBytea(hashPreviewToken(token)));
  if (error) throw error;
  const content = data?.content;
  if (!data || !content || content.deleted_at) return { state: "missing" };
  const state = previewState(data);
  if (state !== "active") return { state };
  return {
    ...(await loadDraft(content)),
    state,
    link: { id: data.id, purpose: data.purpose, lastOpenedAt: data.last_opened_at },
    contentId: content.id,
    live: content.status === "published",
  };
}

async function loadDraft(content: DraftContent) {
  const type = asContentType(content.type);
  const guide = type === "guide";
  const docs = [content.body, ...(guide ? content.sections.map((section) => section.body) : [])];
  const ids = new Set(docAssetIds(docs.map((doc) => migrateDoc(doc).doc)));
  if (content.cover_asset_id) ids.add(content.cover_asset_id);

  const [images, taxonomy] = await Promise.all([
    ids.size > 0 ? selectCmsAssetsByIds(supabaseAdmin, [...ids]) : { data: [], error: null },
    getPublicTaxonomy(),
  ]);
  if (images.error) throw images.error;
  const row = toPublishedRow(content, images.data ?? [], new Date());
  const { article, assets, release } = await buildArticle(row, withDraftTaxonomy(taxonomy, content));

  return { state: "active", article, assets, release };
}
