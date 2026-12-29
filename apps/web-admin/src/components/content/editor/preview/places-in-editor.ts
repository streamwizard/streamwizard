import type { Doc } from "@repo/cms";
import { placesIn, startOf } from "@repo/cms/publish/post-place";
import type { PostPlace } from "@repo/schemas/cms-preview-messages";
import { placeOfSelection } from "@/lib/cms/editor/check-place";
import { checkField, SECTION_TITLE } from "@/lib/cms/editor/dom-marks";
import type { EditorHandle } from "../editor-workspace";

// The places the preview and the editor both have, read from what is on
// screen: that is newer than the last save.

const FIELDS = ["title", "summary", "coverAssetId"] as const;

const sectionTitles = () => [...document.querySelectorAll<HTMLInputElement>(SECTION_TITLE)];
const sectionPlace = (title: HTMLInputElement, section: number): PostPlace => ({
  kind: "section",
  section,
  start: startOf(title.value),
});

export function placesInEditor(editors: readonly EditorHandle[]): PostPlace[] {
  return [
    ...FIELDS.map((field) => ({ kind: "field" as const, field })),
    ...sectionTitles().map(sectionPlace),
    ...editors.flatMap(({ editor, section }) => placesIn(editor.getJSON() as Doc, section)),
  ];
}

/** Where the cursor is. Null when it is somewhere the page doesn't show. */
export function placeOfCursor(editors: readonly EditorHandle[]): PostPlace | null {
  const at = document.activeElement;
  if (!at) return null;
  // The fields of a block in the text are in its editor too.
  const text = editors.find(({ editor }) => !editor.isDestroyed && editor.view.dom.contains(at));
  if (text) return placeOfSelection(text.editor.state.selection, text.section);
  const section = sectionTitles().findIndex((title) => title === at);
  if (section !== -1) return sectionPlace(sectionTitles()[section]!, section);
  const field = FIELDS.find((name) => at.closest(checkField(name)));
  return field ? { kind: "field", field } : null;
}
