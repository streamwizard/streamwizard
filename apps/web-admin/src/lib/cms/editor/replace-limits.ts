import { DRAFT_FIELDS, type FieldInfo, type FieldName } from "@repo/cms/draft/fields";
import type { ContentDraft } from "@/lib/cms/draft";

// Find and replace changes many fields at once, most of them out of sight. So it
// asks here first which ones would get longer than they can be.

/** A text field outside the editors that find and replace covers. */
export interface PlainField {
  field: FieldName;
  /** Its name on screen. */
  label: string;
  value: string;
}

export interface OverLimit {
  label: string;
  length: number;
  max: number;
}

const TEXT_FIELDS = ["title", "summary", "excerpt", "seoTitle", "seoDescription"] as const;

/** Every text of a draft outside the editors. */
export function plainFields(draft: ContentDraft, guide: boolean): PlainField[] {
  return [
    ...TEXT_FIELDS.map((field) => ({ field, label: DRAFT_FIELDS[field].label, value: draft[field] })),
    ...(guide
      ? [
          ...draft.sections.map(({ title }, index) => ({
            field: "sectionTitle" as const,
            label: `Section ${index + 1} title`,
            value: title,
          })),
          ...draft.prerequisites.map((value, index) => ({
            field: "prerequisites" as const,
            label: `Prerequisite ${index + 1}`,
            value,
          })),
        ]
      : []),
  ];
}

/** The draft with every one of those changed. */
export function replaceInPlainFields(draft: ContentDraft, replace: (text: string) => string): ContentDraft {
  const texts: Partial<Pick<ContentDraft, (typeof TEXT_FIELDS)[number]>> = {};
  for (const field of TEXT_FIELDS) texts[field] = replace(draft[field]);
  return {
    ...draft,
    ...texts,
    sections: draft.sections.map((section) => ({ ...section, title: replace(section.title) })),
    prerequisites: draft.prerequisites.map(replace),
  };
}

/** The fields that `replace` would make longer than they can be. One it shortens is never in the way. */
export function overLimitAfter(fields: PlainField[], replace: (text: string) => string): OverLimit[] {
  return fields.flatMap(({ field, label, value }) => {
    const { limit: max }: FieldInfo = DRAFT_FIELDS[field];
    const { length } = replace(value);
    return max !== undefined && length > max && length > value.length ? [{ label, length, max }] : [];
  });
}
