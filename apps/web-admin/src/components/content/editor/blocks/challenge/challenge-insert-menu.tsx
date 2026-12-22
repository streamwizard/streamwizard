"use client";

import type { Editor } from "@tiptap/react";
import { Box, ChevronDown } from "lucide-react";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  ToolbarItem,
} from "@repo/ui";
import type { BlockId, BlockOption } from "@/lib/cms/editor/blocks";
import { unavailableIn } from "@/components/content/editor/blocks/block-inserter";
import { useMenuToText } from "@/components/content/editor/toolbar/focus-text";

// The toolbar's way in to the challenge blocks. Shown only when the editor
// offers them (a challenge's body), next to image and video.

export function ChallengeInsertMenu({
  editor,
  blocks,
  onPick,
}: {
  editor: Editor;
  blocks: readonly BlockOption[];
  onPick: (id: BlockId) => void;
}) {
  const menu = useMenuToText(editor);
  const challengeBlocks = blocks.filter((block) => block.group === "challenge");
  if (challengeBlocks.length === 0) return null;
  return (
    <DropdownMenu onOpenChange={menu.onOpenChange}>
      <ToolbarItem>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            className="h-11 gap-1 px-2 text-sm md:h-8"
            onMouseDown={(event) => event.preventDefault()}
          >
            <Box className="size-4" aria-hidden />
            Challenge
            <ChevronDown className="size-4 opacity-60" aria-hidden />
          </Button>
        </DropdownMenuTrigger>
      </ToolbarItem>
      <DropdownMenuContent align="start" className="w-64" onCloseAutoFocus={menu.onCloseAutoFocus}>
        {challengeBlocks.map((block) => {
          const unavailable = unavailableIn(editor, block.id);
          return (
            <DropdownMenuItem
              key={block.id}
              disabled={unavailable !== null}
              onSelect={() => {
                menu.onPick();
                onPick(block.id);
              }}
              className="flex-col items-start gap-0"
            >
              <span className="text-sm">{block.label}</span>
              <span className="text-xs text-muted-foreground">{unavailable ?? block.hint}</span>
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
