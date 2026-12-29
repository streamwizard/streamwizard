import type { FieldName } from "@repo/cms/draft/fields";

// The attributes the editor finds its own parts by: where a publish check goes
// to, where the outline and the preview scroll to, what gets the focus after a
// section was added or removed. Whoever sets one and whoever looks for one
// both take it from here.

/** On the holder of a field, so a publish check can go to it. */
export const checkFieldMark = (field: FieldName | undefined) => ({ "data-check-field": field });
export const CHECK_FIELD = "[data-check-field]";
export const checkField = (field: FieldName) => `[data-check-field="${field}"]`;

/** On the input with a guide section's title. */
export const SECTION_TITLE_MARK = { "data-outline-section": true };
export const SECTION_TITLE = "[data-outline-section]";

/** Around a whole guide section. */
export const sectionMark = (id: string, folded: boolean) => ({ "data-section-id": id, "data-folded": folded || undefined });
const section = (id: string) => `[data-section-id="${id}"]`;
export const sectionTitleOf = (id: string) => `${section(id)} ${SECTION_TITLE}`;

const idOf = (holder: HTMLElement | null) => holder?.dataset.sectionId ?? null;
/** The section something is in. */
export const sectionAround = (element: Element) => idOf(element.closest("[data-section-id]"));
/** The folded section something is hidden in. */
export const foldedSectionAround = (element: Element) => idOf(element.closest("[data-folded]"));

/** On the button that opens a section's menu. */
export const SECTION_MENU_MARK = { "data-section-menu": true };
export const sectionMenuOf = (id: string) => `${section(id)} [data-section-menu]`;

/** On the button that adds a section at the end. */
export const ADD_SECTION_MARK = { "data-add-section": true };
export const ADD_SECTION = "[data-add-section]";
