import { isMac } from "@repo/ui";

// Every shortcut in the CMS: what the menus and tooltips say, and what the keys
// do. components/content/editor/shortcuts.test.tsx presses each one the way its
// text says.
//
// Written the way Tiptap writes them: Mod is ⌘ on a Mac and Ctrl elsewhere.

export const SHORTCUTS = {
  // Anywhere on the editor's page.
  save: "Mod-s",
  find: "Mod-h",
  focus: "Mod-Shift-Enter",

  // In the text. These are Tiptap's own, listed here to show them.
  undo: "Mod-z",
  redo: "Mod-Shift-z",
  paragraph: "Mod-Alt-0",
  h2: "Mod-Alt-2",
  h3: "Mod-Alt-3",
  h4: "Mod-Alt-4",
  bold: "Mod-b",
  italic: "Mod-i",
  strike: "Mod-Shift-s",
  code: "Mod-e",
  bulletList: "Mod-Shift-8",
  orderedList: "Mod-Shift-7",
  blockquote: "Mod-Shift-b",
  codeBlock: "Mod-Alt-c",

  // In the text, and ours.
  link: "Mod-k",
  /** Google Docs and Word have it too. It also works in text that can't be edited. */
  comment: "Mod-Alt-m",
  moveUp: "Alt-Shift-ArrowUp",
  moveDown: "Alt-Shift-ArrowDown",
  duplicate: "Mod-d",
  delete: "Alt-Shift-Backspace",
  /** From the text to the bars around it. */
  bars: "Alt-F10",
  /** Typed in the text, not held. */
  addBlock: "/",

  // In a dialog.
  submit: "Mod-Enter",
} as const;

export type ShortcutName = keyof typeof SHORTCUTS;

/**
 * Markdown that becomes formatting while it is typed. The ones for a block go at
 * the start of a line, with a space after them (a divider doesn't need one).
 * markdown-rules.test.ts types each one the way it is written here.
 */
export const MARKDOWN = {
  h2: "##",
  h3: "###",
  h4: "####",
  bulletList: "-",
  orderedList: "1.",
  blockquote: ">",
  codeBlock: "```",
  divider: "---",
  note: "> [!NOTE]",
  tip: "> [!TIP]",
  warning: "> [!WARNING]",
  bold: "**text**",
  italic: "*text*",
  strike: "~~text~~",
  code: "`text`",
  link: "[text](address)",
} as const satisfies Partial<Record<ShortcutName | "divider" | "note" | "tip" | "warning", string>>;

/** The Markdown for what a shortcut does, if there is any. */
export const markdownFor = (name: ShortcutName): string | undefined => (MARKDOWN as Record<string, string>)[name];

/** ⌘H hides the browser on a Mac and never reaches the page. Google Docs uses these two as well. */
const OTHER_KEYS_ON_A_MAC: Partial<Record<ShortcutName, string>> = { find: "Mod-Shift-h" };

/** What a key is called: on screen, out loud, and in aria-keyshortcuts. */
type KeyNames = readonly [text: string, spoken: string, aria: string];

const KEYS: Record<string, KeyNames> = {
  Mod: ["Ctrl", "Control", "Control"],
  ArrowUp: ["↑", "Up arrow", "ArrowUp"],
  ArrowDown: ["↓", "Down arrow", "ArrowDown"],
  "/": ["/", "Slash", "/"],
};
const MAC_KEYS: Record<string, KeyNames> = {
  ...KEYS,
  Mod: ["⌘", "Command", "Meta"],
  Alt: ["⌥", "Option", "Alt"],
  Shift: ["⇧", "Shift", "Shift"],
  Backspace: ["⌫", "Delete", "Backspace"],
  Enter: ["↩", "Return", "Enter"],
};
/** The order every menu on a Mac has them in. */
const MAC_ORDER = ["Alt", "Shift", "Mod"];

function keysOf(name: ShortcutName, mac: boolean): { held: string[]; key: string } {
  const held = ((mac && OTHER_KEYS_ON_A_MAC[name]) || SHORTCUTS[name]).split("-");
  const key = held.pop()!;
  if (mac) held.sort((a, b) => MAC_ORDER.indexOf(a) - MAC_ORDER.indexOf(b));
  return { held, key };
}

/** How to write a shortcut down. In a component `mac` comes from useIsMac(). */
export function describeShortcut(name: ShortcutName, mac: boolean) {
  const { held, key } = keysOf(name, mac);
  const names = [...held, key].map((one): KeyNames => {
    const plain = one.length === 1 ? one.toUpperCase() : one;
    return (mac ? MAC_KEYS : KEYS)[one] ?? [plain, plain, plain];
  });
  return {
    /** "Ctrl Shift S", or "⇧⌘S" */
    text: names.map(([text]) => text).join(mac ? "" : " "),
    /** For a screen reader, which may not know the symbols: "Shift Command S" */
    spoken: names.map(([, spoken]) => spoken).join(" "),
    /** For aria-keyshortcuts: "Control+Shift+S" */
    aria: names.map(([, , aria]) => aria).join("+"),
  };
}

/**
 * Whether a key press is this shortcut, for the ones Tiptap doesn't match. Ctrl keeps working on a Mac.
 * There Option types another character, so with that one it is the key that counts, not what it types.
 */
export function isShortcut(
  event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey"> & { keyCode?: number },
  name: ShortcutName,
  mac = isMac(),
): boolean {
  const { held, key } = keysOf(name, mac);
  const typed = mac && event.altKey && key.length === 1 ? String.fromCharCode(event.keyCode ?? 0) : event.key;
  return (
    (event.ctrlKey || event.metaKey) === held.includes("Mod") &&
    event.altKey === held.includes("Alt") &&
    event.shiftKey === held.includes("Shift") &&
    typed.toLowerCase() === key.toLowerCase()
  );
}
