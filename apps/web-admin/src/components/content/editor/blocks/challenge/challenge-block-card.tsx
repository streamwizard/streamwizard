"use client";

import type { Editor } from "@tiptap/react";
import { NodeViewWrapper, useEditorState } from "@tiptap/react";
import { X, type LucideIcon } from "lucide-react";
import type { ChallengeDownloadAttrs } from "@repo/cms";
import { downloadAttrsIn } from "@/lib/cms/editor/challenge-nodes";
import { useLocked } from "@/components/content/editor/lockable";
import { cn } from "@/lib/utils";

// What every challenge block looks like in the editor: a card like the video
// embed's, with a title, a line about what it does on the page, and remove.
// Drag it by its title row (or the block handle); the rest is form.

// The editing surface styles every p and list for prose; inside a card they
// are interface, so their margins and markers go. Spacing here comes from
// gaps and space-y on wrappers instead.
const UNPROSE =
  "[&_p]:!my-0 [&_ul]:!m-0 [&_ul]:!list-none [&_ul]:!p-0 [&_ol]:!m-0 [&_ol]:!list-none [&_ol]:!p-0";

export function ChallengeBlockCard({
  icon: Icon,
  title,
  caption,
  selected,
  onRemove,
  children,
}: {
  icon: LucideIcon;
  title: string;
  caption: React.ReactNode;
  selected: boolean;
  onRemove: () => void;
  children: React.ReactNode;
}) {
  const locked = useLocked();
  return (
    <NodeViewWrapper
      className={cn(
        "my-4 rounded-lg border bg-muted/30 p-4 text-sm leading-normal",
        UNPROSE,
        selected && "ring-2 ring-ring",
      )}
    >
      <div contentEditable={false} className="space-y-4">
        <div className="flex items-start gap-3" data-drag-handle>
          <Icon className="mt-0.5 size-5 shrink-0 text-muted-foreground" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="font-medium">{title}</p>
            <p className="text-xs text-muted-foreground">{caption}</p>
          </div>
          <button
            type="button"
            disabled={locked}
            onClick={onRemove}
            className="rounded-md p-1.5 text-muted-foreground hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
            aria-label={`Remove ${title.toLowerCase()} block`}
          >
            <X className="size-4" />
          </button>
        </div>
        {children}
      </div>
    </NodeViewWrapper>
  );
}

/** The download block's data in the same document, kept current as it changes. Null without one. */
export function useDownloadAttrs(editor: Editor): ChallengeDownloadAttrs | null {
  return useEditorState({ editor, selector: ({ editor: e }) => downloadAttrsIn(e.state.doc) });
}
