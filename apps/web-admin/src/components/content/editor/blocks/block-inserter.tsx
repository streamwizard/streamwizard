"use client";

import { useState } from "react";
import { FloatingMenu } from "@tiptap/react/menus";
import type { Editor } from "@tiptap/react";
import { Plus } from "lucide-react";
import {
  Button,
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@repo/ui";
import {
  BLOCK_GROUP_LABELS,
  blockUnavailable,
  type BlockGroup,
  type BlockId,
  type BlockOption,
} from "@/lib/cms/editor/blocks";
import {
  challengeBlockNode,
  downloadAttrsIn,
  findNodeOfType,
  isChallengeBlockType,
} from "@/lib/cms/editor/challenge-nodes";

// The way in for anyone who doesn't know the toolbar icons by heart: a "+"
// on every empty line, opening the same catalog a slash menu would show.

const GROUPS: BlockGroup[] = ["text", "structure", "media", "challenge"];

/** Why a block can't be added to this editor's document right now, or null. */
export function unavailableIn(editor: Editor, id: BlockId): string | null {
  return blockUnavailable(id, (type) => findNodeOfType(editor.state.doc, type) !== null);
}

/** Puts a block where the cursor is. Image and video need a dialog, so they are handed back. */
export function insertBlock(editor: Editor, id: BlockId, open: (dialog: "image" | "embed") => void) {
  const chain = editor.chain().focus();
  if (isChallengeBlockType(id)) {
    return void chain.insertContent(challengeBlockNode(id, downloadAttrsIn(editor.state.doc)?.loader)).run();
  }
  switch (id) {
    case "paragraph":
      return void chain.setParagraph().run();
    case "heading":
      return void chain.setHeading({ level: 2 }).run();
    case "subheading":
      return void chain.setHeading({ level: 3 }).run();
    case "smallHeading":
      return void chain.setHeading({ level: 4 }).run();
    case "bulletList":
      return void chain.toggleBulletList().run();
    case "orderedList":
      return void chain.toggleOrderedList().run();
    case "quote":
      return void chain.toggleBlockquote().run();
    case "note":
      return void chain.toggleWrap("callout", { variant: "info" }).run();
    case "tip":
      return void chain.toggleWrap("callout", { variant: "tip" }).run();
    case "warning":
      return void chain.toggleWrap("callout", { variant: "warning" }).run();
    case "codeBlock":
      return void chain.toggleCodeBlock().run();
    case "table":
      return void chain.insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run();
    case "divider":
      return void chain.setHorizontalRule().run();
    case "image":
    case "embed":
      return open(id);
  }
}

export function BlockInserter({
  editor,
  blocks,
  onDialog,
}: {
  editor: Editor;
  /** What this editor offers (blocksFor). */
  blocks: readonly BlockOption[];
  onDialog: (dialog: "image" | "embed") => void;
}) {
  const [open, setOpen] = useState(false);

  return (
    <FloatingMenu
      editor={editor}
      // Only on a line with nothing on it: anywhere else it would sit on top
      // of the writing.
      shouldShow={({ editor: e, state }) => {
        const { $from, empty } = state.selection;
        return empty && e.isEditable && $from.parent.type.name === "paragraph" && $from.parent.content.size === 0;
      }}
    >
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-7 rounded-full border bg-background text-muted-foreground shadow-xs"
            aria-label="Add a block"
            title="Add a block"
          >
            <Plus className="size-4" />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-72 p-0">
          <Command>
            <CommandInput placeholder="What do you want to add?" />
            <CommandList>
              <CommandEmpty>Nothing matches.</CommandEmpty>
              {GROUPS.map((group) => {
                const inGroup = blocks.filter((block) => block.group === group);
                if (inGroup.length === 0) return null;
                return (
                  <CommandGroup key={group} heading={BLOCK_GROUP_LABELS[group]}>
                    {inGroup.map((block) => {
                      const unavailable = open ? unavailableIn(editor, block.id) : null;
                      return (
                        <CommandItem
                          key={block.id}
                          value={`${block.label} ${block.keywords.join(" ")}`}
                          disabled={unavailable !== null}
                          onSelect={() => {
                            setOpen(false);
                            insertBlock(editor, block.id, onDialog);
                          }}
                          className="flex-col items-start gap-0"
                        >
                          <span className="text-sm">{block.label}</span>
                          <span className="text-xs text-muted-foreground">{unavailable ?? block.hint}</span>
                        </CommandItem>
                      );
                    })}
                  </CommandGroup>
                );
              })}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
    </FloatingMenu>
  );
}
