import { Extension, isMacOS } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import {
  moveBlock,
  outerBlockPos,
  selectAtomBeside,
  typeBelowAtom,
  type Direction,
} from "@/lib/cms/editor/block-edits";

// Keys that act on whole blocks. The rules live in lib/cms/editor/block-edits.

/** Tiptap's own keys for removing something before and after the caret. */
const BACKWARD = ["Backspace", "Mod-Backspace", "Shift-Backspace"];
const FORWARD = ["Delete", "Mod-Delete"];
const MAC_BACKWARD = ["Ctrl-h", "Alt-Backspace"];
const MAC_FORWARD = ["Ctrl-d", "Ctrl-Alt-Backspace", "Alt-Delete", "Alt-d"];

export const BlockKeys = Extension.create({
  name: "cmsBlockKeys",
  // Before Tiptap's own keymap (100), which removes an image in one press.
  priority: 150,

  addKeyboardShortcuts() {
    const { editor } = this;
    const move = (direction: Direction) => () => {
      const pos = outerBlockPos(editor.state);
      if (pos === null) return false;
      editor.commands.command(({ tr }) => moveBlock(tr, pos, direction));
      // Also at the first and last block, where the key would select text instead.
      return true;
    };
    const select = (direction: Direction) => () => {
      // Right after "## " turned into a heading, Backspace takes that back first.
      if (direction === -1 && editor.commands.undoInputRule()) return true;
      const tr = selectAtomBeside(editor.state, direction);
      if (tr) editor.view.dispatch(tr);
      return tr !== null;
    };
    const mac = isMacOS();
    return {
      "Alt-Shift-ArrowUp": move(-1),
      "Alt-Shift-ArrowDown": move(1),
      ...Object.fromEntries([...BACKWARD, ...(mac ? MAC_BACKWARD : [])].map((key) => [key, select(-1)])),
      ...Object.fromEntries([...FORWARD, ...(mac ? MAC_FORWARD : [])].map((key) => [key, select(1)])),
    };
  },

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey("cmsBlockKeys"),
        props: {
          handleTextInput: (view, _from, _to, text) => {
            const tr = typeBelowAtom(view.state, text);
            if (tr) view.dispatch(tr);
            return tr !== null;
          },
          handleDOMEvents: {
            // An accent or a character that takes several keys: it needs a line to be made in.
            compositionstart: (view) => {
              const tr = view.editable ? typeBelowAtom(view.state, "") : null;
              if (tr) view.dispatch(tr);
              return false;
            },
          },
        },
      }),
    ];
  },
});
