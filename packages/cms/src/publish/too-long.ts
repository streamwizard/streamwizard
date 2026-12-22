import { LIMITS, type ContentDraft } from "../draft/content-draft";
import type { ContentType } from "../tags";

interface TooLongItem {
  message: string;
  /** The guide section it is in, when it is in one. */
  section?: number;
}

/** What the draft stores in full but the site has no room for. */
export function tooLong(type: ContentType, draft: ContentDraft): TooLongItem[] {
  const guide = type === "guide";
  const texts: { name: string; value: string; max: number; section?: number }[] = [
    { name: "the title", value: draft.title, max: LIMITS.title },
    { name: "the excerpt", value: draft.excerpt, max: LIMITS.excerpt },
    { name: "the summary", value: draft.summary, max: LIMITS.summary },
    { name: "the SEO title", value: draft.seoTitle, max: LIMITS.seoTitle },
    { name: "the meta description", value: draft.seoDescription, max: LIMITS.seoDescription },
    ...(guide
      ? [
          ...draft.sections.map(({ title }, section) => ({
            name: "the section title",
            value: title,
            max: LIMITS.sectionTitle,
            section,
          })),
          ...draft.prerequisites.map((value, index) => ({
            name: `prerequisite ${index + 1}`,
            value,
            max: LIMITS.prerequisite,
          })),
        ]
      : []),
  ];
  const items: TooLongItem[] = texts.flatMap(({ name, value, max, section }) => {
    const length = value.trim().length;
    return length > max ? [{ message: `Shorten ${name}: ${length} of ${max} characters.`, section }] : [];
  });
  if (guide && draft.sections.length > LIMITS.sections)
    items.push({ message: `A guide can have up to ${LIMITS.sections} sections.` });
  if (guide && draft.prerequisites.length > LIMITS.prerequisites)
    items.push({ message: `A guide can have up to ${LIMITS.prerequisites} things to have before you start.` });
  return items;
}
