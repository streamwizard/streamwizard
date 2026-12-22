type Keys = Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">;

/**
 * What a key does anywhere on the editor's page. Ctrl/Cmd+S saves a version
 * instead of opening the browser's save dialog, Ctrl/Cmd+H opens find and
 * replace, like in most editors. With Shift they are other keys:
 * Ctrl+Shift+S strikes text through.
 */
export function editorShortcut({ key, ctrlKey, metaKey, altKey, shiftKey }: Keys): "save" | "find" | null {
  if (!(ctrlKey || metaKey) || altKey || shiftKey) return null;
  switch (key.toLowerCase()) {
    case "s":
      return "save";
    case "h":
      return "find";
    default:
      return null;
  }
}
