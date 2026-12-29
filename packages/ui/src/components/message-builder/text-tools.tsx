"use client";

import { useRef, useState } from "react";
import type { VariableDefinition } from "@repo/discord-message";
import { EmojiPicker } from "./emoji-picker";
import type { Caret } from "./inline-text";
import { LinkMenu, type LinkDraft, type LinkMenuProps } from "./link-menu";
import { appendLink, applyLink, findLinkAt, removeLink, type LinkAt, type TextRange } from "./links";
import { VariableMenu } from "./variable-menu";

interface TextToolsOptions<T> {
  /** Null when the text is gone, like one in a field that was removed. */
  read: (target: T) => string | null;
  write: (target: T, value: string) => void;
  /** Discord shows links in some texts only. Which text gets the ones made in this one: itself, when it can have them. */
  linksGoTo: (target: T) => T;
  /** Where things go before a text was clicked. */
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
export function useTextTools<T>({ read, write, linksGoTo, main }: TextToolsOptions<T>) {
  const last = useRef<{ target: T; caret: Caret } | null>(null);
  const lastSpot = () => {
    const spot = last.current;
    return spot && read(spot.target) !== null ? spot : null;
  };

  const remember = (target: T) => (caret: Caret) => {
    last.current = { target, caret };
  };

  const insert = (inserted: string) => {
    const { target, caret } = lastSpot() ?? { target: main, caret: END };
    const text = read(target);
    if (text === null) return;
    const { start, end } = rangeIn(text, caret);
    const after = start + inserted.length;
    last.current = { target, caret: { start: after, end: after } };
    write(target, text.slice(0, start) + inserted + text.slice(end));
  };

  // The link menu works on the spot the caret left. `where` is kept from open
  // to submit: the words to replace, the whole link being edited, or the end.
  const [link, setLink] = useState<{ draft: LinkDraft; target: T; where: TextRange | LinkAt | "end" } | null>(null);

  /** `part`: the menu is of one part of the element, so the link goes there, wherever the caret was. */
  const openLink = (part?: { has: (target: T) => boolean; main: T }) => {
    const spot = lastSpot();
    const from = spot && (!part || part.has(spot.target)) ? spot : { target: part?.main ?? main, caret: END };
    const target = linksGoTo(from.target);
    const [text, words] = [read(target), read(from.target)];
    if (text === null || words === null) return;

    const range = rangeIn(words, from.caret);
    const label = words.slice(range.start, range.end).trim();
    const moved = target !== from.target;
    if (moved || from.caret === END) return setLink({ draft: { label, url: "", existing: false, moved }, target, where: "end" });

    const existing = findLinkAt(text, range);
    setLink({
      draft: existing ? { label: existing.label, url: existing.url, existing: true } : { label, url: "", existing: false },
      target,
      where: existing ?? range,
    });
  };

  const finishLink = (edit: (text: string, where: TextRange | LinkAt | "end") => { text: string; caret: number }) => {
    const text = link && read(link.target);
    if (link && typeof text === "string") {
      const next = edit(text, link.where);
      last.current = { target: link.target, caret: { start: next.caret, end: next.caret } };
      write(link.target, next.text);
    }
    setLink(null);
  };

  return {
    remember,
    insert,
    openLink: () => openLink(),
    openLinkIn: openLink,
    /** The text the link that is being made or changed goes in. */
    linkTarget: link?.target ?? null,
    linkMenu: {
      draft: link?.draft ?? null,
      onOpen: () => openLink(),
      onClose: () => setLink(null),
      onSubmit: (label: string, url: string) =>
        finishLink((text, where) => (where === "end" ? appendLink(text, label, url) : applyLink(text, where, label, url))),
      onRemove: () => finishLink((text, where) => (where !== "end" && "url" in where ? removeLink(text, where) : { text, caret: text.length })),
    },
  };
}

interface TextToolsProps {
  tools: { insert: (inserted: string) => void; linkMenu: LinkMenuProps };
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
