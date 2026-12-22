import { CONTENT_TYPES, type ContentType } from "../content-types";
import { LIMITS, type ContentDraft } from "../draft/content-draft";
import { DRAFT_FIELDS, fieldInSentence } from "../draft/fields";
import type { CheckPlace } from "./place";
import type { ReadinessItem } from "./readiness";

const TEXT_FIELDS = ["title", "excerpt", "summary", "seoTitle", "seoDescription"] as const;

/** What the draft stores in full but the site has no room for. */
export function tooLong(type: ContentType, draft: ContentDraft): ReadinessItem[] {
  const { hasSections, noun } = CONTENT_TYPES[type];
  const texts: { name: string; value: string; max: number; place: CheckPlace }[] = [
    ...TEXT_FIELDS.map((field) => ({
      name: fieldInSentence(field),
      value: draft[field],
      max: DRAFT_FIELDS[field].limit,
      place: { kind: "field", field } as const,
    })),
    ...(hasSections
      ? [
          ...draft.sections.map(({ title }, section) => ({
            name: fieldInSentence("sectionTitle"),
            value: title,
            max: DRAFT_FIELDS.sectionTitle.limit,
            place: { kind: "section", section } as const,
          })),
          ...draft.prerequisites.map((value, index) => ({
            name: `prerequisite ${index + 1}`,
            value,
            max: DRAFT_FIELDS.prerequisites.limit,
            place: { kind: "field", field: "prerequisites", index } as const,
          })),
        ]
      : []),
  ];
  const items: ReadinessItem[] = texts.flatMap(({ name, value, max, place }): ReadinessItem[] => {
    const length = value.trim().length;
    if (length <= max) return [];
    return [{ code: "too_long", severity: "error", message: `Shorten ${name}: ${length} of ${max} characters.`, place }];
  });
  // Both point at the first one that is over.
  if (hasSections && draft.sections.length > LIMITS.sections)
    items.push({
      code: "too_many_sections",
      severity: "error",
      message: `A ${noun.one} can have up to ${LIMITS.sections} sections.`,
      place: { kind: "section", section: LIMITS.sections },
    });
  if (hasSections && draft.prerequisites.length > LIMITS.prerequisites)
    items.push({
      code: "too_many_prerequisites",
      severity: "error",
      message: `A ${noun.one} can have up to ${LIMITS.prerequisites} things to have before you start.`,
      place: { kind: "field", field: "prerequisites", index: LIMITS.prerequisites },
    });
  return items;
}
