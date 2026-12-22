import type { Node as PMNode } from "@tiptap/pm/model";
import { NodeSelection, Selection, TextSelection } from "@tiptap/pm/state";
import type { CheckPlace } from "@repo/cms/publish/place";
import { toneIndex } from "@repo/cms/publish/tone";

// The publish checks name a place in the text by child indexes. This finds it
// in the open editor, where the text can have changed a moment ago. Pure.

export type BlockPlace = Extract<CheckPlace, { kind: "block" }>;

export interface FoundNode {
  node: PMNode;
  pos: number;
}

function nodeAtPath(doc: PMNode, path: readonly number[]): FoundNode | null {
  let node = doc;
  // Where the content of `node` starts.
  let start = 0;
  let pos = 0;
  for (const index of path) {
    if (index >= node.childCount) return null;
    pos = start;
    for (let before = 0; before < index; before++) pos += node.child(before).nodeSize;
    node = node.child(index);
    start = pos + 1;
  }
  return { node, pos };
}

/** What a check found, or null when something else is there by now. */
export function nodeAtPlace(doc: PMNode, place: BlockPlace): FoundNode | null {
  const found = nodeAtPath(doc, place.path);
  return found?.node.type.name === place.node ? found : null;
}

/** The block a check is about: for a link the paragraph it is in. */
export function blockAtPlace(doc: PMNode, place: BlockPlace): FoundNode | null {
  const found = nodeAtPlace(doc, place);
  if (!found?.node.isText) return found;
  const $pos = doc.resolve(found.pos);
  return { node: $pos.parent, pos: $pos.before() };
}

/** Where the cursor goes for a check: in the link, the heading, the first cell, at the em dash. Or the image itself. */
export function selectionAtPlace(doc: PMNode, code: string, place: BlockPlace): Selection | null {
  const found = nodeAtPlace(doc, place);
  if (!found) return null;
  const { node, pos } = found;
  // One character in: before the first one it isn't in the link yet.
  if (node.isText) return TextSelection.create(doc, pos + 1);
  if (node.isAtom) return NodeSelection.create(doc, pos);
  // Each thing that isn't text counts as one character, like it does for the editor.
  const offset = node.isTextblock ? toneIndex(code, node.textBetween(0, node.content.size, "", " ")) : 0;
  return Selection.near(doc.resolve(pos + 1 + Math.max(0, offset)));
}
