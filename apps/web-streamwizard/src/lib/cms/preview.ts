import { hashPreviewToken, isPreviewToken, previewState, toPgBytea, type PreviewState } from "@repo/cms/preview-token";
import { CONTENT_TYPES, asContentType, migrateDoc } from "@repo/cms";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { selectCmsAssetsByIds } from "@repo/supabase/queries/cms/assets";
import { getCmsPreviewByHash } from "@repo/supabase/queries/cms/preview";
import { buildArticle, type BuiltArticle } from "./article";
import { toPublishedRow, withDraftTaxonomy } from "./draft-row";
import { docAssetIds } from "./images";
import type { OpenedLink } from "./preview-opened";
import { getPublicTaxonomy, getPublishedPost, listPublishedPosts } from "./public";
import type { PublicTaxonomy, PublishedRow } from "./published";

// Server-only. What the pages under /preview/[token] show: the saved draft
// behind a valid link, read with the service role (anon can't see drafts at all).

type DraftContent = NonNullable<NonNullable<Awaited<ReturnType<typeof getCmsPreviewByHash>>["data"]>["content"]>;

type StoppedPreview = { state: "missing" } | { state: Exclude<PreviewState, "active">; purpose: string };

interface ActivePreview {
  state: "active";
  link: OpenedLink;
  contentId: string;
  /** On the site right now, in this version or an older one. */
  live: boolean;
  /** Goes up with every save, so the editor can tell which one this is. */
  lockVersion: number;
}

export type PreviewResult = StoppedPreview | (ActivePreview & BuiltArticle);

export type SharingResult =
  | StoppedPreview
  | (ActivePreview & {
      /** Only the cover and the social image are looked up, not the ones in the text. */
      row: PublishedRow;
      taxonomy: PublicTaxonomy;
    });

/** The draft behind a link, when the link still works. */
async function openLink(token: string): Promise<StoppedPreview | { preview: ActivePreview; content: DraftContent }> {
  if (!isPreviewToken(token)) return { state: "missing" };
  const { data, error } = await getCmsPreviewByHash(supabaseAdmin, toPgBytea(hashPreviewToken(token)));
  if (error) throw error;
  const content = data?.content;
  // Whoever opens a post in the trash still sees it next to the editor. A shared link ends with the post.
  if (!data || !content || (content.deleted_at && data.purpose !== "editor")) return { state: "missing" };
  const state = previewState(data);
  if (state !== "active") return { state, purpose: data.purpose };
  const link = { id: data.id, purpose: data.purpose, lastOpenedAt: data.last_opened_at };
  const { id: contentId, lock_version: lockVersion } = content;
  return { preview: { state, link, contentId, live: content.status === "published", lockVersion }, content };
}

/** The post itself: what /preview/[token] shows. */
export async function loadPreview(token: string): Promise<PreviewResult> {
  const opened = await openLink(token);
  if ("state" in opened) return opened;
  const { row, taxonomy } = await loadDraft(opened.content, textImages(opened.content));
  return { ...opened.preview, ...(await buildArticle(row, taxonomy)) };
}

/** What lists, link previews and search engines show of it: /preview/[token]/sharing. */
export async function loadSharing(token: string): Promise<SharingResult> {
  const opened = await openLink(token);
  if ("state" in opened) return opened;
  return { ...opened.preview, ...(await loadDraft(opened.content, [opened.content.og_asset_id])) };
}

/** The version readers see now: /preview/[token]/live. Only for the editor, and only while the post is live. */
export async function loadLive(token: string): Promise<PreviewResult> {
  const opened = await openLink(token);
  if ("state" in opened) return opened;
  const { preview, content } = opened;
  if (preview.link.purpose !== "editor" || !preview.live) return { state: "missing" };
  // By id: the draft can have another address than the live post.
  const type = asContentType(content.type);
  const listed = (await listPublishedPosts(type)).find((post) => post.content_id === content.id);
  const [row, taxonomy] = await Promise.all([listed ? getPublishedPost(type, listed.slug) : null, getPublicTaxonomy()]);
  return row ? { ...preview, ...(await buildArticle(row, taxonomy)) } : { state: "missing" };
}

function textImages(content: DraftContent): string[] {
  const sections = CONTENT_TYPES[asContentType(content.type)].hasSections ? content.sections : [];
  return docAssetIds([content, ...sections].map(({ body }) => migrateDoc(body).doc));
}

/** The row publishing would make of the draft, with its cover and these images. */
async function loadDraft(content: DraftContent, images: (string | null)[]) {
  const ids = [...new Set([content.cover_asset_id, ...images])].filter((id) => id !== null);
  const [assets, taxonomy] = await Promise.all([
    ids.length > 0 ? selectCmsAssetsByIds(supabaseAdmin, ids) : { data: [], error: null },
    getPublicTaxonomy(),
  ]);
  if (assets.error) throw assets.error;
  return {
    row: toPublishedRow(content, assets.data ?? [], new Date()),
    taxonomy: withDraftTaxonomy(taxonomy, content),
  };
}
