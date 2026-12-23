import type { Editor } from "@tiptap/react";
import { linkTo } from "@/lib/cms/editor/link-edits";

/** Points every link to `from` in one editor at `to`. Undo in that editor brings the old one back. */
export function updateLink({ state, view }: Pick<Editor, "state" | "view">, from: string, to: string): boolean {
  const { tr } = state;
  state.doc.descendants((node, pos) => {
    const link = node.marks.find((mark) => mark.type.name === "link" && mark.attrs.href === from);
    // A text can carry one link, so adding the new one replaces it.
    if (link) tr.addMark(pos, pos + node.nodeSize, link.type.create({ ...link.attrs, ...linkTo({ href: to }) }));
  });
  if (tr.docChanged) view.dispatch(tr);
  return tr.docChanged;
}
