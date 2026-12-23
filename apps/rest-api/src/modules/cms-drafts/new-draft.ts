import { randomUUID } from "node:crypto";
import { walk, withKnownPostIds, type Doc } from "@repo/cms";
import { readAgentText, type TextProblem } from "@repo/cms/agent/agent-text";
import type { ContentDraft } from "@repo/cms/draft/content-draft";
import { deriveDraft, emptyDraft, placeholderSlug, slugForTitle } from "@repo/cms/draft/derive-draft";
import type { NewDraft } from "@/modules/cms-drafts/schemas";

// From what an agent sent to a draft like the editor's. Pure.

/**
 * Reads one text after the other, and collects what is wrong with them. Which
 * post a link goes to is for us to look up: only the ids in `known` stay.
 */
export function textReader(known?: ContentDraft) {
  const problems: TextProblem[] = [];
  const read = (text: unknown, where: string): Doc | null => {
    const result = readAgentText(text, where);
    problems.push(...result.problems);
    return withKnownPostIds(result.doc, known);
  };
  return { read, problems };
}

/** `draft` is only there when nothing is wrong with the text. */
export function readNewDraft(input: NewDraft): { draft: ContentDraft | null; problems: TextProblem[] } {
  const { read, problems } = textReader();
  const guide = input.type === "guide" ? input : null;
  const body = read(input.body, "body");
  const sections = (guide?.sections ?? []).flatMap((section, index) => {
    const text = read(section.body, `sections.${index}.body`);
    return text ? [{ id: randomUUID(), title: section.title, anchor: null, body: text }] : [];
  });
  if (!body || problems.length > 0) return { draft: null, problems };
  return {
    draft: {
      ...emptyDraft(),
      title: input.title,
      slug: input.slug ?? slugForTitle(input.title, placeholderSlug()),
      excerpt: input.excerpt ?? "",
      summary: input.summary ?? "",
      seoTitle: input.seoTitle ?? "",
      seoDescription: input.seoDescription ?? "",
      body,
      sections,
      difficulty: guide?.difficulty ?? null,
      estimatedMinutes: guide?.estimatedMinutes ?? null,
      prerequisites: guide?.prerequisites ?? [],
    },
    problems,
  };
}

/** Every picture in the text, with where it is. */
export function imagesIn(draft: ContentDraft): { id: string; where: string }[] {
  const texts = [
    { doc: draft.body, where: "body" },
    ...draft.sections.map(({ body }, index) => ({ doc: body, where: `sections.${index}.body` })),
  ];
  return texts.flatMap(({ doc, where }) => {
    const found: { id: string; where: string }[] = [];
    walk(doc, (node) => {
      if (node.type === "image") found.push({ id: String(node.attrs?.assetId), where });
    });
    return found;
  });
}

/** The columns an agent fills in. The database takes no others from it either. */
export function storedFields(type: NewDraft["type"], draft: ContentDraft) {
  const { fields, sections } = deriveDraft(type, draft);
  const { title, slug, excerpt, summary, body, body_text, toc, word_count, reading_time_minutes } = fields;
  const { seo_title, seo_description, difficulty, estimated_minutes, prerequisites } = fields;
  return {
    fields: {
      ...{ title, slug, excerpt, summary, body, body_text, toc, word_count, reading_time_minutes },
      ...{ seo_title, seo_description, difficulty, estimated_minutes, prerequisites },
    },
    sections: sections ?? [],
  };
}
