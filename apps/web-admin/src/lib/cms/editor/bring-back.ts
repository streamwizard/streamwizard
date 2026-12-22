import type { ContentDraft, DraftSection } from "@/lib/cms/draft";
import { insertSection, putBack } from "@/lib/cms/editor/sections";

// One part of an older version, back in the draft. Pure.

export type FieldKey = Exclude<keyof ContentDraft, "sections">;

export type Part =
  | { kind: "fields"; values: Partial<Omit<ContentDraft, "sections">> }
  /** `order`: ids of the sections in the version, for its old place. `move`: it goes there also when it is still in the guide. */
  | { kind: "section"; section: DraftSection; order: string[]; move: boolean }
  /** Takes a section away again: undoes bringing back a deleted one. */
  | { kind: "without"; id: string };

export function fieldPart(version: ContentDraft, key: FieldKey): Part {
  return { kind: "fields", values: { [key]: version[key] } };
}

export function sectionPart(version: ContentDraft, id: string, move: boolean): Part | null {
  const section = version.sections.find((one) => one.id === id);
  return section ? { kind: "section", section, order: version.sections.map((one) => one.id), move } : null;
}

/** A primary category counts only while the post is in that category (deriveDraft), so it brings that along. */
function withItsCategory(draft: ContentDraft, values: Partial<ContentDraft>): Partial<ContentDraft> {
  const primary = values.primaryCategoryId;
  if (!primary || values.categoryIds || draft.categoryIds.includes(primary)) return values;
  return { ...values, categoryIds: [...draft.categoryIds, primary] };
}

export interface BroughtBack {
  draft: ContentDraft;
  /** Puts back what was there before. */
  undo: Part;
  /** The section's old link is another section's now. It gets a new one from its title. */
  linkTaken: boolean;
}

/** The draft with this part in it, everything else as it is. */
export function bringBack(draft: ContentDraft, part: Part): BroughtBack {
  if (part.kind === "fields") {
    const values = withItsCategory(draft, part.values);
    const before = Object.fromEntries(Object.keys(values).map((key) => [key, draft[key as FieldKey]]));
    return { draft: { ...draft, ...values }, undo: { kind: "fields", values: before }, linkTaken: false };
  }
  const id = part.kind === "without" ? part.id : part.section.id;
  const others = draft.sections.filter((one) => one.id !== id);
  const index = draft.sections.findIndex((one) => one.id === id);
  const now = draft.sections[index];
  const undo: Part = now
    ? { kind: "section", section: now, order: draft.sections.map((one) => one.id), move: true }
    : { kind: "without", id };
  if (part.kind === "without") return { draft: { ...draft, sections: others }, undo, linkTaken: false };

  const { anchor } = part.section;
  const linkTaken = anchor !== null && others.some((one) => one.anchor === anchor);
  const section = linkTaken ? { ...part.section, anchor: null } : part.section;
  const sections =
    now && !part.move ? insertSection(others, index, section) : putBack(others, { section, order: part.order });
  return { draft: { ...draft, sections }, undo, linkTaken };
}
