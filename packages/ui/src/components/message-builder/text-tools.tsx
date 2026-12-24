"use client";

import { useRef, useState } from "react";
import type { VariableDefinition } from "@repo/discord-message";
import { EmojiPicker } from "./emoji-picker";
import type { Caret } from "./inline-text";
import { LinkMenu, type LinkDraft } from "./link-menu";
import { applyLink, findLinkAt, removeLink, type LinkAt, type TextRange } from "./links";
import { VariableMenu } from "./variable-menu";

interface TextToolsOptions<T> {
  /** Null when the text is gone, like one in a field that was removed. */
  read: (target: T) => string | null;
  write: (target: T, value: string) => void;
  /** Discord renders masked links in some texts only. */
  takesLinks: (target: T) => boolean;
  /** Where things go before a text was clicked, and links from a text that takes none. */
  main: T;
}

/** A caret past every text: things go at the end. */
const END: Caret = { start: -1, end: -1 };

const rangeIn = (text: string, caret: Caret): TextRange => ({
  start: caret.start < 0 ? text.length : Math.min(caret.start, text.length),
  end: caret.end < 0 ? text.length : Math.min(caret.end, text.length),
});

/**
 * Emoji, variables and links for an element with several texts. They land
 * where the caret last was: opening their menu blurs the text, so the spot is
 * remembered on the way out. `T` says which text of the element it was.
 */
export function useTextTools<T>({ read, write, takesLinks, main }: TextToolsOptions<T>) {
  const last = useRef<{ target: T; caret: Caret } | null>(null);
  const spotFor = (fits: (target: T) => boolean) => {
    const spot = last.current;
    return spot && read(spot.target) !== null && fits(spot.target) ? spot : { target: main, caret: END };
  };

  const remember = (target: T) => (caret: Caret) => {
    last.current = { target, caret };
  };

  const insert = (inserted: string) => {
    const { target, caret } = spotFor(() => true);
    const text = read(target);
    if (text === null) return;
    const { start, end } = rangeIn(text, caret);
    const after = start + inserted.length;
    last.current = { target, caret: { start: after, end: after } };
    write(target, text.slice(0, start) + inserted + text.slice(end));
  };

  // The link menu works on the spot the caret left. `where` is kept from open
  // to submit: the words to replace, or the whole link being edited.
  const [draft, setDraft] = useState<LinkDraft | null>(null);
  const linkSpot = useRef<{ target: T; where: TextRange | LinkAt } | null>(null);

  const openLink = () => {
    const { target, caret } = spotFor(takesLinks);
    const text = read(target);
    if (text === null) return;
    const range = rangeIn(text, caret);
    const existing = findLinkAt(text, range);
    linkSpot.current = { target, where: existing ?? range };
    setDraft(
      existing
        ? { label: existing.label, url: existing.url, existing: true }
        : { label: text.slice(range.start, range.end).trim(), url: "", existing: false },
    );
  };

  const finishLink = (edit: (text: string, where: TextRange | LinkAt) => { text: string; caret: number }) => {
    const spot = linkSpot.current;
    const text = spot && read(spot.target);
    if (spot && typeof text === "string") {
      const next = edit(text, spot.where);
      last.current = { target: spot.target, caret: { start: next.caret, end: next.caret } };
      write(spot.target, next.text);
    }
    setDraft(null);
  };

  return {
    remember,
    insert,
    openLink,
    linkMenu: {
      draft,
      onOpen: openLink,
      onClose: () => setDraft(null),
      onSubmit: (label: string, url: string) => finishLink((text, where) => applyLink(text, where, label, url)),
      onRemove: () => finishLink((text, where) => ("url" in where ? removeLink(text, where) : { text, caret: where.end })),
    },
  };
}

interface TextToolsProps {
  tools: Pick<ReturnType<typeof useTextTools>, "insert" | "linkMenu">;
  variables: VariableDefinition[];
  disabled?: boolean;
}

/** The buttons for useTextTools, for an element's toolbar. */
export function TextTools({ tools, variables, disabled }: TextToolsProps) {
  return (
    <>
      <EmojiPicker onPick={tools.insert} disabled={disabled} />
      <VariableMenu variables={variables} onPick={tools.insert} disabled={disabled} />
      <LinkMenu {...tools.linkMenu} disabled={disabled} />
    </>
  );
}
