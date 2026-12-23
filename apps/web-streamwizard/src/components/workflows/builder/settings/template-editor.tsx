"use client";

import { cn } from "@repo/ui";
import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef } from "react";
import { canBeEmpty, parseTemplate, type TemplateSegment, valueToken } from "./template-segments";
import { mentionAt } from "./value-mention";
import { valuePillClass } from "./value-pill";

// A text box where each {{ value }} shows as a chip with its label, like a
// mention in Discord. A chip is one piece: Backspace or Delete next to it
// removes all of it, and the caret never lands inside. Typing "@" starts a
// mention: the parent shows the matching values and the pick replaces the
// "@query". The DOM is ours, not React's: text nodes and one non-editable
// span per value, read back into the stored string on every input.

export type TemplateEditorHandle = {
  /** Puts a value chip in place of the "@query", or where the caret was last. */
  insertValue(path: string): void;
  /** Types an "@" at the caret, which opens the list ("Insert value"). */
  startMention(): void;
  /** Closes the list and leaves the typed "@query" as text (Escape). */
  closeMention(): void;
  /** What the open value says when it's empty. */
  setFallback(value: OpenValue, fallback: string): void;
  /** Back to typing, right after that value. */
  leaveValue(value: OpenValue): void;
};

/** A value the streamer tapped, to set what to say when it's empty. */
export type OpenValue = { chip: HTMLElement; label: string; fallback: string };

/** An open "@" mention: what's typed after the "@", and where the "@" is on screen. */
export type MentionState = { query: string; rect: DOMRect } | null;

type TemplateEditorProps = {
  id: string;
  value: string;
  placeholder?: string;
  /** Its name for a screen reader; without it the label with the id `<id>-label` names it. */
  label?: string;
  /** Value path to label. A path it doesn't know shows as a red "unknown value" chip. */
  labels: Map<string, string>;
  onChange(value: string): void;
  /** A value was tapped. */
  onOpenValue(value: OpenValue): void;
  /** The "@" mention opened, changed or closed. */
  onMention(state: MentionState): void;
  /** A key pressed while a mention is open. True when the list used it (arrows, Enter, Tab, Escape). */
  onMentionKey(key: string): boolean;
};

const isChip = (node: Node | null | undefined): node is HTMLElement =>
  node instanceof HTMLElement && node.dataset.token !== undefined;

type ValueSegment = Extract<TemplateSegment, { type: "value" }>;

/** The value a chip in the box stands for. */
function chipValue(el: HTMLElement): ValueSegment | null {
  const [value] = parseTemplate(el.dataset.token ?? "");
  return value?.type === "value" ? value : null;
}

function chipText(label: string, fallback: string): string {
  return fallback.trim() ? `${label}, or "${fallback}"` : label;
}

function chip({ raw, path, fallback }: ValueSegment, labels: Map<string, string>): HTMLElement {
  const el = document.createElement("span");
  const label = labels.get(path);
  el.dataset.token = raw;
  el.contentEditable = "false";
  el.textContent = chipText(label ?? "unknown value", fallback);
  if (label && canBeEmpty(path)) {
    el.role = "button";
    el.tabIndex = 0;
  }
  el.title = label ? path : `${path} isn't available here. Remove it and pick a value again.`;
  el.className = cn("inline-block text-sm leading-snug select-all", el.role && "cursor-pointer", valuePillClass(label !== undefined));
  return el;
}

function build(root: HTMLElement, value: string, labels: Map<string, string>) {
  root.replaceChildren(
    ...parseTemplate(value).map((segment) =>
      segment.type === "text" ? document.createTextNode(segment.text) : chip(segment, labels),
    ),
  );
}

function read(node: Node): string {
  let out = "";
  for (const child of node.childNodes) {
    if (child instanceof Text) out += child.data;
    else if (isChip(child)) out += child.dataset.token;
    else if (child instanceof HTMLBRElement) out += "\n";
    else {
      // A browser that wraps lines in blocks instead of line breaks.
      if (out && !out.endsWith("\n")) out += "\n";
      out += read(child);
    }
  }
  return out;
}

/** The node right before (or after) a collapsed caret, if the caret sits on a text edge or between nodes. */
function neighbour(root: HTMLElement, direction: "before" | "after"): Node | null {
  const selection = window.getSelection();
  if (!selection || !selection.isCollapsed || selection.rangeCount === 0) return null;
  const { startContainer: container, startOffset: offset } = selection.getRangeAt(0);
  if (!root.contains(container)) return null;
  if (container instanceof Text) {
    if (direction === "before") return offset === 0 ? container.previousSibling : null;
    return offset === container.data.length ? container.nextSibling : null;
  }
  return container.childNodes[direction === "before" ? offset - 1 : offset] ?? null;
}

function placeAtEnd(root: HTMLElement) {
  const range = document.createRange();
  range.selectNodeContents(root);
  range.collapse(false);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

/** The raw text from the start of the box to the caret. */
function textBeforeCaret(root: HTMLElement): string {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return "";
  const range = document.createRange();
  range.selectNodeContents(root);
  range.setEnd(selection.getRangeAt(0).startContainer, selection.getRangeAt(0).startOffset);
  return range.toString();
}

function placeAfter(node: Node) {
  const range = document.createRange();
  range.setStartAfter(node);
  range.collapse(true);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

/** The "@query" the caret is in: its text node, where the "@" is and the caret. */
type MentionRange = { node: Text; start: number; end: number };

function findMention(root: HTMLElement): MentionRange & { query: string } | null {
  const selection = window.getSelection();
  if (!selection || !selection.isCollapsed || selection.rangeCount === 0) return null;
  const { startContainer: node, startOffset: end } = selection.getRangeAt(0);
  if (!(node instanceof Text) || !root.contains(node)) return null;
  const found = mentionAt(node.data.slice(0, end));
  return found && { node, start: found.start, end, query: found.query };
}

/** Where the "@" is on screen, for the list to open under it. */
function mentionRect({ node, start }: MentionRange): DOMRect {
  const range = document.createRange();
  range.setStart(node, start);
  range.setEnd(node, start + 1);
  return range.getBoundingClientRect();
}

export const TemplateEditor = forwardRef<TemplateEditorHandle, TemplateEditorProps>(function TemplateEditor(
  { id, value, placeholder, label, labels, onChange, onOpenValue, onMention, onMentionKey },
  ref,
) {
  const root = useRef<HTMLDivElement>(null);
  // What the DOM holds now. A `value` that differs came from outside (undo, a new step) and is drawn again.
  const shown = useRef<string | null>(null);
  // Every keystroke saves the step, which makes a new labels map with the same
  // labels; only a real change (a step added or removed) redraws the chips.
  const labelsKey = [...labels].map(([path, label]) => `${path}=${label}`).join("\n");
  const shownLabels = useRef<string | null>(null);
  // The last caret inside the box, so "Insert value" lands where the streamer was typing.
  const lastRange = useRef<Range | null>(null);
  const mention = useRef<MentionRange | null>(null);
  // Escape closes the list for this "@" only; typing a new one opens it again.
  const dismissed = useRef<{ node: Text; start: number } | null>(null);

  /** Opens, updates or closes the list after every input or caret move. */
  const syncMention = () => {
    const el = root.current;
    const found = el && document.activeElement === el ? findMention(el) : null;
    const isDismissed = !!found && dismissed.current?.node === found.node && dismissed.current.start === found.start;
    // Once the caret leaves that "@" (or it's deleted), a new "@" there opens the list again.
    if (!isDismissed) dismissed.current = null;
    mention.current = found && !isDismissed ? found : null;
    onMentionRef.current(mention.current && found ? { query: found.query, rect: mentionRect(found) } : null);
  };
  const onMentionRef = useRef(onMention);
  useEffect(() => {
    onMentionRef.current = onMention;
  });

  useLayoutEffect(() => {
    const el = root.current;
    if (!el || (shown.current === value && shownLabels.current === labelsKey)) return;
    build(el, value, labels);
    shown.current = value;
    shownLabels.current = labelsKey;
    lastRange.current = null;
    // `labels` is read through labelsKey: a new map with the same labels must not redraw.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, labelsKey]);

  useEffect(() => {
    const follow = () => {
      const selection = window.getSelection();
      const range = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
      if (range && root.current?.contains(range.startContainer)) {
        lastRange.current = range.cloneRange();
        syncMention();
      }
    };
    document.addEventListener("selectionchange", follow);
    return () => document.removeEventListener("selectionchange", follow);
    // syncMention reads only refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const emit = () => {
    const el = root.current;
    if (!el) return;
    const text = read(el);
    // Left empty, browsers keep a stray <br> that would hide the placeholder.
    if (text === "") el.replaceChildren();
    shown.current = text;
    onChange(text);
  };

  useImperativeHandle(ref, () => ({
    insertValue(path) {
      const el = root.current;
      if (!el) return;
      el.focus();
      const node = chip({ type: "value", raw: valueToken(path), path, fallback: "" }, labels);
      const at = mention.current;
      if (at && el.contains(at.node)) {
        // The pill takes the place of the typed "@query".
        const range = document.createRange();
        range.setStart(at.node, at.start);
        range.setEnd(at.node, Math.min(at.end, at.node.data.length));
        range.deleteContents();
        range.insertNode(node);
      } else if (lastRange.current && el.contains(lastRange.current.startContainer)) {
        lastRange.current.deleteContents();
        lastRange.current.insertNode(node);
      } else {
        el.append(node);
      }
      placeAfter(node);
      emit();
      syncMention();
    },
    startMention() {
      const el = root.current;
      if (!el) return;
      el.focus();
      if (lastRange.current && el.contains(lastRange.current.startContainer)) {
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(lastRange.current);
      } else {
        placeAtEnd(el);
      }
      // A space first when the caret is right after a word, so the "@" starts one.
      const before = textBeforeCaret(el);
      document.execCommand("insertText", false, before && !/\s$/.test(before) ? " @" : "@");
    },
    closeMention() {
      if (mention.current) dismissed.current = { node: mention.current.node, start: mention.current.start };
      syncMention();
    },
    setFallback({ chip: el, label: name }, fallback) {
      const path = chipValue(el)?.path;
      if (!path || !root.current?.contains(el)) return;
      el.dataset.token = valueToken(path, fallback);
      el.textContent = chipText(name, fallback);
      emit();
    },
    leaveValue({ chip: el }) {
      if (!root.current?.contains(el)) return;
      root.current.focus();
      placeAfter(el);
    },
  }));

  /** Opens the tapped value. False when it isn't one, or one that is never empty. */
  const openValue = (target: EventTarget): boolean => {
    const el = target as HTMLElement;
    const value = isChip(el) ? chipValue(el) : null;
    const name = value && canBeEmpty(value.path) ? labels.get(value.path) : undefined;
    if (!value || !name) return false;
    onOpenValue({ chip: el, label: name, fallback: value.fallback });
    return true;
  };

  /** Takes a value out of the box and puts the caret where it was. */
  const removeChip = (el: HTMLElement) => {
    const before = el.previousSibling;
    root.current?.focus();
    el.remove();
    if (before) placeAfter(before);
    emit();
  };

  return (
    <div
      id={id}
      ref={root}
      role="textbox"
      aria-label={label}
      aria-labelledby={label ? undefined : `${id}-label`}
      aria-multiline
      contentEditable="plaintext-only"
      suppressContentEditableWarning
      spellCheck
      data-placeholder={placeholder}
      onInput={() => {
        emit();
        syncMention();
      }}
      onBlur={() => onMentionRef.current(null)}
      onClick={(e) => openValue(e.target)}
      onKeyDown={(e) => {
        if (mention.current && onMentionKey(e.key)) {
          e.preventDefault();
          return;
        }
        const focused = isChip(e.target as Node) ? (e.target as HTMLElement) : null;
        if (focused && (e.key === "Enter" || e.key === " ") && openValue(focused)) e.preventDefault();
        if (e.key !== "Backspace" && e.key !== "Delete") return;
        const next = focused ?? (root.current && neighbour(root.current, e.key === "Backspace" ? "before" : "after"));
        if (!isChip(next)) return;
        e.preventDefault();
        removeChip(next);
      }}
      onPaste={(e) => {
        // Plain text only; typed braces stay text, pills come from the "@" list.
        e.preventDefault();
        document.execCommand("insertText", false, e.clipboardData.getData("text/plain"));
      }}
      className={cn(
        "border-input dark:bg-input/30 min-h-[4.5rem] w-full cursor-text whitespace-pre-wrap break-words rounded-md border bg-transparent px-3 py-2 text-sm shadow-xs outline-none",
        "focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px]",
        "empty:before:text-muted-foreground empty:before:pointer-events-none empty:before:content-[attr(data-placeholder)]",
      )}
    />
  );
});
