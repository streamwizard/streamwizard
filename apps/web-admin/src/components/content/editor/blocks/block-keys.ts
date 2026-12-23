import { Extension, isMacOS } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { outerBlockPos, selectAtomBeside, typeBelowAtom, type Direction } from "@/lib/cms/editor/block-edits";
import { SHORTCUTS } from "@/lib/cms/shortcuts";
import { runBlockAction, type BlockAction } from "./block-actions";
import { curlTyped } from "./curly-quotes";
import { undoRule } from "./undo-rule";

// Keys that act on whole blocks. The rules live in lib/cms/editor/block-edits.
//
// Move, duplicate and delete are keys that nothing here needs otherwise:
// - Alt+Shift with an arrow moves a paragraph in Word too.
// - Ctrl+D duplicates in most editors. In the text it replaces the browser's
//   bookmark key, which still works everywhere else on the page.
// - Not Ctrl+Shift+Backspace or Delete: that is where Chrome and Firefox
//   clear the browsing data.
// Screen readers use Insert, Caps Lock or Ctrl+Alt (Ctrl+Option on a Mac).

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
    const act = (action: BlockAction) => () => {
      runBlockAction(editor, action, outerBlockPos(editor.state));
      // Also when it can't be done: the browser has something else for each of these keys.
      return true;
    };
    const select = (direction: Direction) => () => {
      // Right after "## " turned into a heading, Backspace takes that back first.
      if (direction === -1 && undoRule(editor)) return true;
      const tr = selectAtomBeside(editor.state, direction);
      if (tr) editor.view.dispatch(tr);
      return tr !== null;
    };
    const mac = isMacOS();
    return {
      [SHORTCUTS.moveUp]: act("moveUp"),
      [SHORTCUTS.moveDown]: act("moveDown"),
      [SHORTCUTS.duplicate]: act("duplicate"),
      [SHORTCUTS.delete]: act("delete"),
      // The other delete key, where there is one. The menus show the first.
      "Alt-Shift-Delete": act("delete"),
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
            if (!tr) return false;
            view.dispatch(tr);
            curlTyped(view, text.length);
            return true;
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
