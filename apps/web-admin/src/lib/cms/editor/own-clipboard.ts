import { DOMSerializer, type Schema } from "@tiptap/pm/model";

// Text copied in our own editor keeps everything: images, videos, callouts and
// heading anchors come back exactly as they were. The paste cleaner
// (cleanPastedHtml) is for other people's markup and would take those out, so
// our own HTML carries a mark that lets it through.
//
// The mark is a convenience, not a guarantee: any page can write it. What is
// kept is still decided by the editor's schema and by sanitizeDoc on save.
// ProseMirror's own data-pm-slice can't be the mark, other editors write it too.

const MARK = "data-sw-cms";

/** Whether clipboard HTML was copied from this editor. */
export function isOwnClipboard(html: string): boolean {
  return html.includes(`${MARK}="1"`);
}

class MarkedSerializer extends DOMSerializer {
  override serializeFragment(...args: Parameters<DOMSerializer["serializeFragment"]>) {
    const result = super.serializeFragment(...args);
    // Runs again, with a target, for the inside of every block. Only the outside is marked.
    const [, , target] = args;
    if (!target) result.firstElementChild?.setAttribute(MARK, "1");
    return result;
  }
}

/** Writes the clipboard's HTML like ProseMirror does, with our mark on the first element. */
export function ownClipboardSerializer(schema: Schema): DOMSerializer {
  const base = DOMSerializer.fromSchema(schema);
  return new MarkedSerializer(base.nodes, base.marks);
}
