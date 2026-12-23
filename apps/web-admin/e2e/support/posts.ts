import { randomUUID } from "node:crypto";
import { deriveDraft, emptyDraft } from "@repo/cms/draft/derive-draft";
import type { Doc } from "@repo/cms";
import { insertPendingCmsAsset, markCmsAssetReady } from "@repo/supabase/queries/cms/assets";
import { saveCmsAuthor } from "@repo/supabase/queries/cms/authors";
import {
  getCmsContentForEditor,
  getCmsRevision,
  insertCmsContent,
  listCmsRevisions,
  saveCmsDraft,
} from "@repo/supabase/queries/cms/content";
import type { Json } from "@repo/supabase/types/supabase";
import { database, type TestAdmin } from "./admins";
import { ADMIN_URL, SITE_URL } from "./env";

export interface TestPost {
  id: string;
  slug: string;
  title: string;
  /** The first paragraph. */
  text: string;
  editorUrl: string;
  siteUrl: string;
}

async function addAuthor(admin: TestAdmin): Promise<string> {
  const { data, error } = await saveCmsAuthor(
    database(),
    null,
    { slug: admin.name, name: admin.name, role_title: null, bio: null, avatar_asset_id: null, social_links: {}, user_id: admin.id },
    [],
  );
  if (error) throw error;
  return (data as { id: string }).id;
}

/** An admin has one author profile, for all of their posts. */
const authors = new Map<string, Promise<string>>();
function authorOf(admin: TestAdmin): Promise<string> {
  const author = authors.get(admin.id) ?? addAuthor(admin);
  authors.set(admin.id, author);
  return author;
}

/** An image in the media library. Its file is nowhere: the fixtures answer for the CDN. */
async function addImage(admin: TestAdmin): Promise<string> {
  const id = randomUUID();
  const inserted = await insertPendingCmsAsset(database(), {
    id,
    key: `cms/${id}.png`,
    originalName: "cover.png",
    mimeType: "image/png",
    sizeBytes: 100,
    width: 1600,
    height: 900,
    alt: "A test picture",
    isDecorative: false,
    fingerprint: null,
    createdBy: admin.id,
  });
  const ready = await markCmsAssetReady(database(), id, 100);
  if (inserted.error || ready.error) throw inserted.error ?? ready.error;
  return id;
}

const paragraphs = (...texts: string[]): Doc => ({
  ...emptyDraft().body,
  content: texts.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })),
});

/** A saved blog draft with everything it needs to be published. */
export async function readyDraft(admin: TestAdmin): Promise<TestPost> {
  const slug = `e2e-${randomUUID()}`;
  const title = `Post ${slug.slice(4, 12)}`;
  const text = `The first paragraph of ${title}.`;
  const [authorId, coverAssetId, created] = await Promise.all([
    authorOf(admin),
    addImage(admin),
    insertCmsContent(database(), { type: "blog", slug, createdBy: admin.id }),
  ]);
  if (created.error) throw created.error;
  const { id } = created.data;
  const { fields } = deriveDraft("blog", {
    ...emptyDraft(),
    title,
    slug,
    excerpt: "A post from the browser tests, with an excerpt that is long enough to pass.",
    coverAssetId,
    body: paragraphs(text),
  });
  const { error } = await saveCmsDraft(database(), {
    contentId: id,
    actorId: admin.id,
    expected: { lockVersion: 0 },
    fields: fields as Record<string, Json>,
    sections: null,
    authorIds: [authorId],
    categoryIds: null,
    tagIds: null,
    relatedIds: null,
    revision: "none",
  });
  if (error) throw error;
  return { id, slug, title, text, editorUrl: `${ADMIN_URL}/content/${id}`, siteUrl: `${SITE_URL}/blog/${slug}` };
}

/** The post as the database has it. */
export async function storedPost(id: string) {
  const { data, error } = await getCmsContentForEditor(database(), id);
  if (error || !data) throw error ?? new Error(`No post ${id}`);
  return data;
}

/** The title and all text of the stored draft, to look for something in. */
export async function storedText(id: string): Promise<string> {
  const { title, slug, body } = await storedPost(id);
  return JSON.stringify([title, slug, body]);
}

/** Every version in the post's history, as text. */
export async function revisionTexts(id: string): Promise<string[]> {
  const { data, error } = await listCmsRevisions(database(), id, 1, 50);
  if (error) throw error;
  const revisions = await Promise.all(data.map((row) => getCmsRevision(database(), id, row.id)));
  return revisions.map(({ data: revision }) => JSON.stringify(revision?.snapshot));
}

/** As if the time of a scheduled post, or of a planned update, came a minute ago. Not a shared query: no app may do this. */
export async function makeDue(id: string) {
  const publishAt = new Date(Date.now() - 60_000).toISOString();
  const { error } = await database().from("cms_content").update({ publish_at: publishAt }).eq("id", id).not("publish_at", "is", null);
  if (error) throw error;
}
