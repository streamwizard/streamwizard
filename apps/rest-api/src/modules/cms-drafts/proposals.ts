import { randomUUID } from "node:crypto";
import { CONTENT_TYPES, type ContentType } from "@repo/cms";
import { proposedText, type ProposedText } from "@repo/cms/agent/proposed-text";
import type { TextProblem } from "@repo/cms/agent/agent-text";
import type { ContentDraft, DraftSection } from "@repo/cms/draft/content-draft";
import { contentType, draftFromRow, rowHasFutureBody } from "@repo/cms/draft/draft-row";
import { missingImages, refusal, type DraftStore, type Refusal } from "@/modules/cms-drafts/drafts";
import { textReader } from "@/modules/cms-drafts/new-draft";
import type { Proposal } from "@/modules/cms-drafts/schemas";

// A change an agent proposes to a post. It is stored next to the post, which
// stays as it is until an admin takes the change over in the editor.

/** What the database is asked to store. */
export interface StoredProposal {
  contentId: string;
  /** The version of the text in `base`. */
  contentVersion: number;
  base: ProposedText;
  proposed: ProposedText;
  note: string | null;
}

/** The post with the agent's changes in it. `draft` is only there when nothing is wrong with them. */
export function readProposal(
  type: ContentType,
  current: ContentDraft,
  input: Proposal,
): { draft: ContentDraft | null; problems: TextProblem[] } {
  const { read, problems } = textReader(current);
  if (!CONTENT_TYPES[type].hasSections)
    for (const where of ["sections", "prerequisites"] as const)
      if (input[where]) problems.push({ where, message: "Only a guide has these. Leave it out." });

  const body = input.body === undefined ? current.body : read(input.body, "body");
  const known = new Map(current.sections.map((section) => [section.id, section]));
  const sections = input.sections?.flatMap((section, index): DraftSection[] => {
    const now = section.id === undefined ? null : known.get(section.id);
    if (now === undefined) {
      problems.push({ where: `sections.${index}.id`, message: "This post has no section with this id, or it's in the list twice." });
      return [];
    }
    if (now) known.delete(now.id);
    const text = section.body === undefined ? now?.body : read(section.body, `sections.${index}.body`);
    const title = section.title ?? now?.title;
    if (title === undefined || text === undefined) {
      problems.push({ where: `sections.${index}`, message: "A new section needs a title and a body." });
      return [];
    }
    return text ? [{ id: now?.id ?? randomUUID(), title, anchor: now?.anchor ?? null, body: text }] : [];
  });
  if (!body || problems.length > 0) return { draft: null, problems };
  return {
    draft: {
      ...current,
      title: input.title ?? current.title,
      excerpt: input.excerpt ?? current.excerpt,
      summary: input.summary ?? current.summary,
      seoTitle: input.seoTitle ?? current.seoTitle,
      seoDescription: input.seoDescription ?? current.seoDescription,
      prerequisites: input.prerequisites ?? current.prerequisites,
      body,
      sections: sections ?? current.sections,
    },
    problems,
  };
}

export type ProposeResult =
  | { kind: "created"; id: string }
  | { kind: "problems"; problems: TextProblem[] }
  | { kind: "not_found" | "too_new" | "changed" | "too_many_proposals" }
  | Refusal;

const PROPOSAL_REFUSALS = {
  cms_agent_too_many_proposals: "too_many_proposals",
  cms_conflict: "changed",
  cms_not_found: "not_found",
} as const;

/** What the database refuses about a proposal. Null: something else went wrong. */
export function proposalRefusal(error: { message: string; details?: string | null }): ProposeResult | null {
  const kind = PROPOSAL_REFUSALS[error.message as keyof typeof PROPOSAL_REFUSALS];
  return kind ? { kind } : refusal(error);
}

/** Stores a proposed change. The post itself is only read. */
export async function proposeChange(
  store: DraftStore,
  keyId: string,
  contentId: string,
  input: Proposal,
): Promise<ProposeResult> {
  const row = await store.load(contentId);
  if (!row || row.deleted_at) return { kind: "not_found" };
  if (rowHasFutureBody(row)) return { kind: "too_new" };
  // The database looks again when it stores the proposal.
  if (row.content_version !== input.contentVersion) return { kind: "changed" };

  const current = draftFromRow(row);
  const { draft, problems } = readProposal(contentType(row), current, input);
  if (!draft) return { kind: "problems", problems };
  const missing = await missingImages(store, draft, current);
  if (missing.length > 0) return { kind: "problems", problems: missing };

  const [base, proposed] = [proposedText(current), proposedText(draft)];
  if (Bun.deepEquals(base, proposed))
    return { kind: "problems", problems: [{ where: "", message: "This is what the post says already." }] };
  return store.propose(keyId, { contentId, contentVersion: input.contentVersion, base, proposed, note: input.note || null });
}
