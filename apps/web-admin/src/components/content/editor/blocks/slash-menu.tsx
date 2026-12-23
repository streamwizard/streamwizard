"use client";

import { useEffect, useId, useRef } from "react";
import { createPortal } from "react-dom";
import { flip, shift, size, type Middleware } from "@floating-ui/dom";
import { Extension } from "@tiptap/core";
import type { Editor } from "@tiptap/react";
import Suggestion, { exitSuggestion, type SuggestionProps } from "@tiptap/suggestion";
import { BLOCK_MARKDOWN, BLOCKS, type BlockId, type BlockOption, type BlockSection } from "@/lib/cms/editor/blocks";
import { opensSlashMenu, slashSections } from "@/lib/cms/editor/slash-query";
import { SHORTCUTS } from "@/lib/cms/shortcuts";
import { unavailableIn } from "@/components/content/editor/blocks/block-inserter";
import { cn } from "@/lib/utils";

// "/" opens the same catalog the "+" button shows, without leaving the
// keyboard. The "+" is how it is found; this is how it is used once it's
// known, so both read from lib/cms/editor/blocks and neither can list a block the
// other doesn't have.

const MAX_HEIGHT = 320;
/** Room kept between the menu and the edges of the screen. */
const EDGE = 8;

const setMaxHeight = (element: HTMLElement, height: number) => {
  element.style.maxHeight = `${Math.max(0, Math.min(MAX_HEIGHT, height))}px`;
};

/** Measures the menu at its full height. Otherwise one that was made small once keeps fitting where it is. */
const fullHeight: Middleware = {
  name: "fullHeight",
  fn: ({ elements, middlewareData }) => {
    if (middlewareData.fullHeight) return {};
    setMaxHeight(elements.floating, MAX_HEIGHT);
    return { data: { measured: true }, reset: { rects: true } };
  },
};

export interface SlashMenuState {
  /** What was typed after the "/". */
  query: string;
  /** What to choose from. Empty when nothing matches. */
  sections: BlockSection[];
  /** Which block Enter would pick, counted over all sections. */
  index: number;
  /** The one way a block is picked: takes out the "/" and what follows, and puts the block in. */
  pick: (block: BlockOption) => void;
  /** Where the menu is drawn. The suggestion plugin keeps it next to the "/". */
  container: HTMLElement;
}

export interface SlashMenuOptions {
  onChange: (state: SlashMenuState | null) => void;
  onPick: (editor: Editor, id: BlockId) => void;
  /** What this editor offers (blocksFor). */
  blocks: readonly BlockOption[];
}

const blocksIn = (sections: BlockSection[]) => sections.flatMap((section) => section.blocks);

export const SlashMenu = Extension.create<SlashMenuOptions>({
  name: "cmsSlashMenu",

  addOptions() {
    return { onChange: () => {}, onPick: () => {}, blocks: BLOCKS };
  },

  // Tabbed away. Not when the whole window loses focus: then the editor stays the active element.
  onBlur() {
    const { view } = this.editor;
    if (document.activeElement !== view.dom) exitSuggestion(view);
  },

  addProseMirrorPlugins() {
    const { blocks, onChange, onPick } = this.options;
    // A block that can't be added again (the one download block) isn't offered.
    const offered = (editor: Editor) => blocks.filter((block) => unavailableIn(editor, block.id) === null);
    return [
      Suggestion<BlockOption, BlockOption>({
        editor: this.editor,
        char: SHORTCUTS.addBlock,
        allowSpaces: false,
        startOfLine: false,
        allow: ({ editor, state, range }) => opensSlashMenu(state.doc, range.from, range.to, offered(editor)),
        command: ({ editor, range, props }) => {
          editor.chain().focus().deleteRange(range).run();
          onPick(editor, props.id);
        },
        // Ours, below: it needs the full height first.
        flip: false,
        floatingUi: {
          strategy: "fixed",
          middleware: [
            fullHeight,
            flip({ padding: EDGE }),
            shift({ padding: EDGE }),
            size({
              padding: EDGE,
              apply: ({ availableHeight, elements }) => setMaxHeight(elements.floating, availableHeight),
            }),
          ],
        },
        render: () => {
          let state: SlashMenuState | null = null;
          let unmount: (() => void) | null = null;

          const show = (next: SlashMenuState | null) => {
            state = next;
            onChange(next);
          };
          const update = (props: SuggestionProps<BlockOption, BlockOption>, container: HTMLElement) =>
            show({
              query: props.query,
              sections: slashSections(props.query, offered(props.editor)),
              // Something else was typed, so the best match is another one.
              index: state?.query === props.query ? state.index : 0,
              pick: props.command,
              container,
            });

          return {
            onStart: (props) => {
              const container = document.createElement("div");
              // Fixed from the start, or it would stretch the page until it is measured.
              container.className = "fixed top-0 left-0 z-50 flex";
              unmount = props.mount(container);
              update(props, container);
            },
            onUpdate: (props) => {
              if (state) update(props, state.container);
            },
            onKeyDown: ({ event }) => {
              if (!state || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
                return false;
              }
              const all = blocksIn(state.sections);
              if (all.length === 0) return false;
              if (event.key === "ArrowDown") show({ ...state, index: (state.index + 1) % all.length });
              else if (event.key === "ArrowUp") show({ ...state, index: (state.index - 1 + all.length) % all.length });
              else if (event.key === "Enter" || event.key === "Tab") state.pick(all[state.index]!);
              else return false;
              return true;
            },
            onExit: () => {
              unmount?.();
              unmount = null;
              show(null);
            },
          };
        },
      }),
    ];
  },
});

/** The list itself. The caret stays in the editor, so that is where screen readers are told about it. */
export function SlashMenuList({ editor, state }: { editor: Editor; state: SlashMenuState }) {
  const uid = useId();
  const listId = `${uid}-blocks`;
  const list = useRef<HTMLDivElement>(null);
  const { sections, index, query, container, pick } = state;
  const blocks = blocksIn(sections);
  const active = blocks[index];
  const activeId = active && `${listId}-${active.id}`;
  const { dom } = editor.view;

  const open = blocks.length > 0;
  useEffect(() => {
    if (!open) return;
    dom.setAttribute("aria-expanded", "true");
    dom.setAttribute("aria-controls", listId);
    return () => {
      dom.removeAttribute("aria-expanded");
      dom.removeAttribute("aria-controls");
    };
  }, [dom, listId, open]);
  useEffect(() => {
    if (!activeId) return;
    dom.setAttribute("aria-activedescendant", activeId);
    return () => dom.removeAttribute("aria-activedescendant");
  }, [dom, activeId]);

  // Only the list scrolls. scrollIntoView would take the page along.
  useEffect(() => {
    const scroller = list.current;
    const option = activeId ? document.getElementById(activeId) : null;
    if (!scroller || !option) return;
    const above = option.offsetTop;
    const below = above + option.offsetHeight - scroller.clientHeight;
    if (index === 0) scroller.scrollTop = 0;
    else if (above < scroller.scrollTop) scroller.scrollTop = above;
    else if (below > scroller.scrollTop) scroller.scrollTop = below;
  }, [activeId, index]);

  return createPortal(
    <div className="relative w-64 overflow-y-auto rounded-lg border bg-popover p-1 shadow-md" ref={list}>
      {open && (
        <div id={listId} role="listbox" aria-label="Add a block">
          {sections.map((section, position) => {
            const labelId = section.label ? `${listId}-group-${position}` : undefined;
            return (
              <div key={section.label ?? "matches"} role={labelId ? "group" : "presentation"} aria-labelledby={labelId}>
                {section.label && (
                  <div id={labelId} className="px-2 py-1.5 text-xs font-medium text-muted-foreground">
                    {section.label}
                  </div>
                )}
                {section.blocks.map((block) => (
                  <button
                    key={block.id}
                    id={`${listId}-${block.id}`}
                    type="button"
                    role="option"
                    tabIndex={-1}
                    aria-selected={block === active}
                    // The caret stays in the editor: the click must not take focus.
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => pick(block)}
                    className={cn(
                      "flex w-full items-start justify-between gap-2 rounded-md px-2 py-1.5 text-left",
                      block === active && "bg-muted",
                    )}
                  >
                    <span className="flex flex-col">
                      <span className="text-sm">{block.label}</span>
                      <span className="text-xs text-muted-foreground">{block.hint}</span>
                    </span>
                    {/* A screen reader would read out every sign of it, on every option. */}
                    {BLOCK_MARKDOWN[block.id] && (
                      <span aria-hidden className="shrink-0 font-mono text-xs leading-5 text-muted-foreground">
                        {BLOCK_MARKDOWN[block.id]}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            );
          })}
        </div>
      )}
      {/* Always there: a screen reader only reads out what changes in it. */}
      <p role="status" className={open ? "sr-only" : "px-2 py-1.5 text-sm text-muted-foreground"}>
        {open ? "" : `No block called '${query}'. Keep typing, or press Esc.`}
      </p>
    </div>,
    container,
  );
}
