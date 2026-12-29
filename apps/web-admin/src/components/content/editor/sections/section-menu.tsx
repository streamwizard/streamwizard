"use client";

import { useRef, useState } from "react";
import {
  BetweenHorizontalEnd,
  BetweenHorizontalStart,
  ClipboardCopy,
  Copy,
  MoreHorizontal,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@repo/ui";
import { ConfirmButton } from "@/components/content/confirm-button";
import type { DraftSection } from "@/lib/cms/draft";
import { SECTION_MENU_MARK } from "@/lib/cms/editor/dom-marks";
import { useLocked } from "../lockable";
import { copySection } from "./copy-section";

/** Deleting more words than this asks first. Anything shorter only offers Undo. */
export const ASK_OVER_WORDS = 300;

// Menu rows tall enough to hit with a thumb.
const ITEM = "min-h-11 md:min-h-8";

export function SectionMenu({
  section,
  number,
  words,
  full,
  onAdd,
  onDuplicate,
  onDelete,
}: {
  section: DraftSection;
  number: number;
  words: number;
  /** The guide has as many sections as it can hold. */
  full: boolean;
  onAdd: (where: "above" | "below") => void;
  onDuplicate: () => void;
  onDelete: () => void;
}) {
  const locked = useLocked();
  const [asking, setAsking] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  // Runs once the menu is closed and gave focus back, so it can put focus somewhere else.
  const chosen = useRef<(() => void) | null>(null);
  const afterClose = (action: () => void) => {
    chosen.current = action;
  };

  const copy = () =>
    copySection(section).then(
      () => toast.success("Section copied. Paste it in any post."),
      () => toast.error("Your browser didn't allow copying. Select the text and copy it yourself."),
    );

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            ref={button}
            type="button"
            variant="ghost"
            size="icon"
            className="size-11 md:size-8"
            aria-label={`Actions for section ${number}`}
            {...SECTION_MENU_MARK}
          >
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="w-44"
          onCloseAutoFocus={() => {
            chosen.current?.();
            chosen.current = null;
          }}
        >
          <DropdownMenuItem className={ITEM} disabled={full || locked} onSelect={() => afterClose(onDuplicate)}>
            <Copy aria-hidden />
            Duplicate
          </DropdownMenuItem>
          <DropdownMenuItem className={ITEM} disabled={full || locked} onSelect={() => afterClose(() => onAdd("above"))}>
            <BetweenHorizontalEnd aria-hidden />
            Add above
          </DropdownMenuItem>
          <DropdownMenuItem className={ITEM} disabled={full || locked} onSelect={() => afterClose(() => onAdd("below"))}>
            <BetweenHorizontalStart aria-hidden />
            Add below
          </DropdownMenuItem>
          <DropdownMenuItem className={ITEM} onSelect={() => void copy()}>
            <ClipboardCopy aria-hidden />
            Copy
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            className={ITEM}
            variant="destructive"
            disabled={locked}
            onSelect={() => afterClose(() => (words > ASK_OVER_WORDS ? setAsking(true) : onDelete()))}
          >
            <Trash2 aria-hidden />
            Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ConfirmButton
        open={asking && !locked}
        onOpenChange={setAsking}
        onCloseAutoFocus={() => button.current?.focus()}
        title={`Delete section ${number}?`}
        description={`Its ${words} words go with it. You can undo it for 10 seconds, and after that get it back from Revisions.`}
        onConfirm={onDelete}
      />
    </>
  );
}
