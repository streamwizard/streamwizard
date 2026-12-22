import type { Node } from "@tiptap/pm/model";

/** How many blocks are left without the empty paragraphs at the end. */
function writtenBlocks(doc: Node): number {
  let count = doc.childCount;
  while (count > 0) {
    const last = doc.child(count - 1);
    if (last.type.name !== "paragraph" || last.content.size > 0) break;
    count -= 1;
  }
  return count;
}

/**
 * Whether two versions of a document say the same. Empty paragraphs at the end
 * don't count: the editor adds one under a post that is empty or ends in an
 * image as soon as someone clicks into it.
 */
export function sameContent(a: Node, b: Node): boolean {
  const count = writtenBlocks(a);
  if (count !== writtenBlocks(b)) return false;
  for (let i = 0; i < count; i++) if (!a.child(i).eq(b.child(i))) return false;
  return true;
}
