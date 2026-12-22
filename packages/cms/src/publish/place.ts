import type { Doc } from "../doc";
import type { FieldName } from "../draft/fields";

/** Where in a post a check points, so the editor can take the writer there. */
export type CheckPlace =
  /** `index` says which one, in a field that is a list. */
  | { kind: "field"; field: Exclude<FieldName, "sectionTitle">; index?: number }
  /** A guide section as a whole: its title. */
  | { kind: "section"; section: number }
  /** Something in the text: child indexes from the root, and the type of what is there. No section: the body or intro. */
  | { kind: "block"; section?: number; path: number[]; node: string };

/** A guide's texts with their section, in reading order. Any other post only has its body. */
export function textsOf(draft: { body: Doc; sections: { body: Doc }[] }, guide: boolean): { doc: Doc; section?: number }[] {
  return [{ doc: draft.body }, ...(guide ? draft.sections.map(({ body }, section) => ({ doc: body, section })) : [])];
}
