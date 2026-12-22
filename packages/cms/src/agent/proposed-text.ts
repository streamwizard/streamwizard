import { stampDoc } from "../doc-version";
import type { ContentDraft } from "../draft/content-draft";

// What an agent's proposal is about: the text of a post, never its settings,
// its address or who made it. Pure.

export const PROPOSED_FIELDS = [
  "title",
  "excerpt",
  "summary",
  "seoTitle",
  "seoDescription",
  "body",
  "prerequisites",
  "sections",
] as const satisfies readonly (keyof ContentDraft)[];

export type ProposedText = Pick<ContentDraft, (typeof PROPOSED_FIELDS)[number]>;

/** The text of a draft as cms_proposals stores it, with the version of our format it was written in. */
export function proposedText(draft: ContentDraft): ProposedText {
  const { title, excerpt, summary, seoTitle, seoDescription, prerequisites } = draft;
  return {
    ...{ title, excerpt, summary, seoTitle, seoDescription, prerequisites },
    body: stampDoc(draft.body),
    sections: draft.sections.map(({ id, title, anchor, body }) => ({ id, title, anchor, body: stampDoc(body) })),
  };
}
