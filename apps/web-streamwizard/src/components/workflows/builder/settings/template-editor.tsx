"use client";

import { cn } from "@repo/ui";
import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef } from "react";
import { parseTemplate, valueToken } from "./template-segments";

// A text box where each {{ value }} shows as a chip with its label, like a
// mention in Discord. A chip is one piece: Backspace or Delete next to it
// removes all of it, and the caret never lands inside. The DOM is ours, not
// React's: text nodes and one non-editable span per value. It is read back
// into the stored string on every input, so the saved value is unchanged.

export type TemplateEditorHandle = {
  /** Puts a value chip where the caret was last, replacing any selection. */
  insertValue(path: string): void;
};

type TemplateEditorProps = {
  id: string;
  value: string;
  placeholder?: string;
  /** Value path to label. A path it doesn't know shows as a red "unknown value" chip. */
  labels: Map<string, string>;
  onChange(value: string): void;
  /** "{" was typed: open the value picker. */
  onRequestValue(): void;
};

const isChip = (node: Node | null | undefined): node is HTMLElement =>
  node instanceof HTMLElement && node.dataset.token !== undefined;

function chip(raw: string, path: string, labels: Map<string, string>): HTMLElement {
  const el = document.createElement("span");
  const label = labels.get(path);
  el.dataset.token = raw;
  el.contentEditable = "false";
  el.textContent = label ?? "unknown value";
  el.title = label ? path : `${path} isn't available here. Remove it and pick a value again.`;
  el.className = cn(
    "mx-px inline-block rounded px-1 align-baseline text-sm leading-snug select-all",
    label ? "bg-primary/15 text-primary" : "bg-red-500/15 text-red-600",
  );
  return el;
}

function build(root: HTMLElement, value: string, labels: Map<string, string>) {
  root.replaceChildren(
    ...parseTemplate(value).map((segment) =>
      segment.type === "text" ? document.createTextNode(segment.text) : chip(segment.raw, segment.path, labels),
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

function placeAfter(node: Node) {
  const range = document.createRange();
  range.setStartAfter(node);
  range.collapse(true);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

export const TemplateEditor = forwardRef<TemplateEditorHandle, TemplateEditorProps>(function TemplateEditor(
  { id, value, placeholder, labels, onChange, onRequestValue },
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
      if (range && root.current?.contains(range.startContainer)) lastRange.current = range.cloneRange();
    };
    document.addEventListener("selectionchange", follow);
    return () => document.removeEventListener("selectionchange", follow);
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
      const range = lastRange.current && el.contains(lastRange.current.startContainer) ? lastRange.current : null;
      const node = chip(valueToken(path), path, labels);
      if (range) {
        range.deleteContents();
        range.insertNode(node);
      } else {
        el.append(node);
      }
      placeAfter(node);
      emit();
    },
  }));

  return (
    <div
      id={id}
      ref={root}
      role="textbox"
      aria-multiline
      contentEditable="plaintext-only"
      suppressContentEditableWarning
      spellCheck
      data-placeholder={placeholder}
      onInput={emit}
      onBeforeInput={(e) => {
        const data = (e.nativeEvent as InputEvent).data;
        if (data === "{") {
          e.preventDefault();
          onRequestValue();
        }
      }}
      onKeyDown={(e) => {
        if (e.key !== "Backspace" && e.key !== "Delete") return;
        const el = root.current;
        const next = el && neighbour(el, e.key === "Backspace" ? "before" : "after");
        if (!isChip(next)) return;
        e.preventDefault();
        const before = next.previousSibling;
        next.remove();
        if (before) placeAfter(before);
        emit();
      }}
      onPaste={(e) => {
        // Plain text only; typed braces stay text, chips come from the picker.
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
