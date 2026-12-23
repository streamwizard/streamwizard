import type { ContentType } from "@repo/cms";
import type { TextProblem } from "@repo/cms/agent/agent-text";
import type { ContentDraft } from "@repo/cms/draft/content-draft";
import { contentType, draftFromRow, rowHasFutureBody, type EditorRow } from "@repo/cms/draft/draft-row";
import type { LinkCheck } from "@repo/cms/publish/link-check";
import { itemSection, publishReadiness } from "@repo/cms/publish/readiness";
import type { SlugUse } from "@repo/cms/publish/slug-use";
import type { CmsContentListRow } from "@repo/supabase/queries/cms/content";
import { imagesIn, readNewDraft, storedFields } from "@/modules/cms-drafts/new-draft";
import type { ProposeResult, StoredProposal } from "@/modules/cms-drafts/proposals";
import type { ListQuery, NewDraft } from "@/modules/cms-drafts/schemas";

// What an admin's AI agent can do with posts: list them, read one, have a text
// checked and add a draft. Proposing a change is in proposals.ts. There is no function here that publishes, changes
// or deletes one, and the database role behind `create` couldn't either.

export type Refusal = { kind: "key_refused" } | { kind: "too_many_writes"; retryAfterS: number };
export type CreateResult = { kind: "created"; id: string } | { kind: "too_many_drafts" } | Refusal;

/** What the database functions for agents refuse. Null: something else went wrong. */
export function refusal(error: { message: string; details?: string | null }): Refusal | null {
  if (error.message === "cms_agent_key_refused") return { kind: "key_refused" };
  if (error.message === "cms_agent_too_many_writes")
    return { kind: "too_many_writes", retryAfterS: Math.max(1, Number(error.details) || 60) };
  return null;
}

/** What the database refuses about a new draft. Null: something else went wrong. */
export function createRefusal(error: { message: string; details?: string | null }): CreateResult | null {
  return error.message === "cms_agent_too_many_drafts" ? { kind: "too_many_drafts" } : refusal(error);
}

/** Everything these need from the database. */
export interface DraftStore {
  list: (query: ListQuery) => Promise<{ rows: CmsContentListRow[]; total: number }>;
  load: (id: string) => Promise<EditorRow | null>;
  /** Which of these images aren't in the media library. */
  missingImages: (ids: string[]) => Promise<string[]>;
  slugUse: (type: ContentType, slug: string) => Promise<SlugUse | null>;
  links: (type: ContentType, draft: ContentDraft) => Promise<LinkCheck>;
  /** The draft with the id of the post in every link to one of ours. */
  withPostIds: (type: ContentType, draft: ContentDraft) => Promise<ContentDraft>;
  create: (keyId: string, type: NewDraft["type"], stored: ReturnType<typeof storedFields>) => Promise<CreateResult>;
  propose: (keyId: string, proposal: StoredProposal) => Promise<ProposeResult>;
}

export async function listDrafts(store: DraftStore, query: ListQuery) {
  const { rows, total } = await store.list(query);
  return {
    drafts: rows.map((row) => ({
      id: row.id,
      type: row.type,
      status: row.status,
      reviewState: row.review_state,
      title: row.title,
      slug: row.slug,
      onSite: row.published !== null,
      updatedAt: row.updated_at,
    })),
    page: query.page,
    total,
  };
}

/** The text of one post, in our own format. Null when it isn't there, or in the trash. */
export async function readDraft(store: DraftStore, id: string) {
  const row = await store.load(id);
  if (!row || row.deleted_at) return null;
  // web-admin can be a deploy ahead. Half a text is worse than none.
  if (rowHasFutureBody(row)) return "too_new" as const;
  const draft = draftFromRow(row);
  return {
    id: row.id,
    type: contentType(row),
    status: row.status,
    reviewState: row.review_state,
    contentVersion: row.content_version,
    title: draft.title,
    slug: draft.slug,
    excerpt: draft.excerpt,
    summary: draft.summary,
    seoTitle: draft.seoTitle,
    seoDescription: draft.seoDescription,
    difficulty: draft.difficulty,
    estimatedMinutes: draft.estimatedMinutes,
    prerequisites: draft.prerequisites,
    body: draft.body,
    sections: draft.sections.map(({ id: sectionId, title, body }) => ({ id: sectionId, title, body })),
  };
}

/** The pictures in a draft that aren't in the media library. Those `before` had already don't count. */
export async function missingImages(store: DraftStore, draft: ContentDraft, before?: ContentDraft): Promise<TextProblem[]> {
  const had = new Set(before ? imagesIn(before).map(({ id }) => id) : []);
  const images = imagesIn(draft).filter(({ id }) => !had.has(id));
  if (images.length === 0) return [];
  const missing = new Set(await store.missingImages([...new Set(images.map(({ id }) => id))]));
  return images
    .filter(({ id }) => missing.has(id))
    .map(({ id, where }) => ({ where, message: `There is no image ${id} in the media library.` }));
}

async function read(store: DraftStore, input: NewDraft): Promise<ReturnType<typeof readNewDraft>> {
  const result = readNewDraft(input);
  const problems = result.draft ? await missingImages(store, result.draft) : [];
  return problems.length > 0 ? { draft: null, problems } : result;
}

export interface CheckResult {
  /** What has to change before the text can be stored. */
  problems: TextProblem[];
  /** The checks a post gets before it goes live. Some only a person can do, like picking a cover. */
  checks: { severity: "error" | "warning"; message: string; section?: number }[];
}

/** Says what is wrong with a text, and stores nothing. */
export async function checkDraft(store: DraftStore, input: NewDraft): Promise<CheckResult> {
  const { draft, problems } = await read(store, input);
  if (!draft) return { problems, checks: [] };
  const [slugUse, links] = await Promise.all([store.slugUse(input.type, draft.slug), store.links(input.type, draft)]);
  const checks = publishReadiness(input.type, draft, { slugUse, links });
  return { problems, checks: checks.map((item) => ({ severity: item.severity, message: item.message, section: itemSection(item) })) };
}

/** A new draft that waits for a read. Nothing is stored while there are problems. */
export async function createDraft(
  store: DraftStore,
  keyId: string,
  input: NewDraft,
): Promise<CreateResult | { kind: "problems"; problems: TextProblem[] }> {
  const { draft, problems } = await read(store, input);
  if (!draft) return { kind: "problems", problems };
  return store.create(keyId, input.type, storedFields(input.type, await store.withPostIds(input.type, draft)));
}
