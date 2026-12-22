import { Extension, type Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { ReadinessItem } from "@repo/cms/publish/readiness";
import { blockAtPlace, type BlockPlace } from "@/lib/cms/editor/check-place";

// A dot in the margin of each block a publish check is about. For the eye
// only: the Checks tab says the same in words. The checks come a moment after
// a key press, so until then a mark moves along with its block.

export interface PlaceToMark {
  place: BlockPlace;
  severity: ReadinessItem["severity"];
}

interface Mark {
  pos: number;
  /** The type of the block. Something else there means the block is gone. */
  type: string;
  severity: ReadinessItem["severity"];
}

interface Marks {
  /** As they were given. */
  places: PlaceToMark[];
  marks: Mark[];
  decorations: DecorationSet;
}

// Absolute without a top: in the padding of the text, next to the block's first line.
const DOT = "before:absolute before:left-1 before:mt-2.5 before:size-2 before:rounded-full";
// Filled or open, so it isn't only the colour that says how bad it is.
const LOOKS = {
  error: `${DOT} before:bg-destructive`,
  warning: `${DOT} before:border-2 before:border-amber-500`,
};

const key = new PluginKey<Marks>("cmsCheckMarks");

function draw(doc: PMNode, places: PlaceToMark[], marks: Mark[]): Marks {
  const decorations = marks.map(({ pos, severity }) =>
    Decoration.node(pos, pos + doc.nodeAt(pos)!.nodeSize, { class: LOOKS[severity], "data-check-mark": severity }),
  );
  return { places, marks, decorations: DecorationSet.create(doc, decorations) };
}

function markPlaces(doc: PMNode, places: PlaceToMark[]): Marks {
  const marks = new Map<number, Mark>();
  for (const { place, severity } of places) {
    const block = blockAtPlace(doc, place);
    // One dot for a block, and what blocks publishing goes first.
    if (block && marks.get(block.pos)?.severity !== "error")
      marks.set(block.pos, { pos: block.pos, type: block.node.type.name, severity });
  }
  return draw(doc, places, [...marks.values()]);
}

export const CheckMarks = Extension.create({
  name: "cmsCheckMarks",
  addProseMirrorPlugins() {
    return [
      new Plugin<Marks>({
        key,
        state: {
          init: (_, { doc }) => draw(doc, [], []),
          apply: (tr, current) => {
            const given = tr.getMeta(key) as PlaceToMark[] | undefined;
            if (given) return markPlaces(tr.doc, given);
            if (!tr.docChanged || current.marks.length === 0) return current;
            // Text from elsewhere (use-outside-text) can replace the marked blocks, and the checks can say the same about it.
            if (tr.getMeta("preventUpdate")) return markPlaces(tr.doc, current.places);
            const moved = current.marks
              .map((mark) => ({ ...mark, pos: tr.mapping.map(mark.pos) }))
              .filter(({ pos, type }) => tr.doc.nodeAt(pos)?.type.name === type);
            return draw(tr.doc, current.places, moved);
          },
        },
        props: { decorations: (state) => key.getState(state)?.decorations },
      }),
    ];
  },
});

/** Marks these places and no others. Does nothing when they are the ones it has. */
export function setCheckMarks(editor: Editor, places: PlaceToMark[]): void {
  if (editor.isDestroyed) return;
  const { state, dispatch } = editor.view;
  if (JSON.stringify(key.getState(state)?.places) === JSON.stringify(places)) return;
  dispatch(state.tr.setMeta(key, places));
}
