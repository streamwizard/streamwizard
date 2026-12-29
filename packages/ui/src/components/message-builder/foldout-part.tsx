"use client";

import { useId, useState } from "react";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { ChevronRight, GripVertical, ListChevronsUpDown, TextInitial, X } from "lucide-react";
import type { FoldoutItem, VariableDefinition } from "@repo/discord-message";
import { cn } from "../../lib/utils";
import { DISCORD } from "./discord-styles";
import { EDIT_ONLY, PART_BUTTON } from "./element-shell";
import { InlineText, type Caret } from "./inline-text";

export type PartText = "label" | "description" | "text";

interface FoldoutPartProps {
  item: FoldoutItem;
  open: boolean;
  /** A part that was just added starts in its title. */
  startEditing: boolean;
  /** One part has nowhere to go. */
  sortable: boolean;
  variables: VariableDefinition[];
  disabled?: boolean;
  onOpenChange: (open: boolean) => void;
  onChange: (patch: Partial<Omit<FoldoutItem, "id">>) => void;
  onRemove: () => void;
  onCaret: (side: PartText, caret: Caret) => void;
  onLinkShortcut: () => void;
}

/** One line of a fold-out with what is behind it. A click beside the words opens it, a click on them edits them. */
export function FoldoutPart({
  item,
  open,
  startEditing,
  sortable,
  variables,
  disabled,
  onOpenChange,
  onChange,
  onRemove,
  onCaret,
  onLinkShortcut,
}: FoldoutPartProps) {
  const contentId = useId();
  const name = item.label.trim() || "Untitled part";
  // An empty description takes no room, as in Discord. Its button opens it for typing.
  const [describing, setDescribing] = useState(false);
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
    id: item.id,
    disabled: !sortable || disabled,
  });

  const toggleBesideText = (event: React.MouseEvent) => {
    const target = event.target as Element;
    if (target.closest("button") || (!disabled && target.closest("[role=textbox], textarea"))) return;
    onOpenChange(!open);
  };

  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition, borderColor: DISCORD.line, backgroundColor: DISCORD.embed }}
      className={cn("group/part relative border-t py-3 first:border-t-0", isDragging && "z-10 opacity-80")}
    >
      <div className="flex cursor-pointer flex-wrap items-start gap-2" onClick={toggleBesideText}>
        {/* A text box is as wide as it can be, so it makes room for the controls beside the title. */}
        <div className="min-w-0 flex-1 sm:pointer-fine:has-[textarea]:pr-20">
          <InlineText
            value={item.label}
            onChange={(label) => onChange({ label })}
            onCaret={(caret) => onCaret("label", caret)}
            variables={variables}
            placeholder="Title"
            aria-label="Fold-out title"
            plain
            startEditing={startEditing}
            disabled={disabled}
            className="font-medium leading-[1.375] text-[#f2f3f5]"
            // Discord cuts a title after one line and a description after two.
            viewClassName="w-fit max-w-full overflow-hidden text-ellipsis whitespace-nowrap"
          />
          {(item.description || describing) && (
            <InlineText
              value={item.description}
              onChange={(description) => onChange({ description })}
              onCaret={(caret) => {
                onCaret("description", caret);
                setDescribing(false);
              }}
              variables={variables}
              placeholder="Description"
              aria-label="Fold-out description"
              plain
              startEditing={describing}
              disabled={disabled}
              className="text-xs leading-4 text-[#949ba4]"
              viewClassName="line-clamp-2 w-fit max-w-full"
            />
          )}
        </div>

        {/* Beside the title on a hover. A touch screen has no hover and a narrow one no room, so there they get a line of their own. */}
        <div
          className={cn(
            "order-last -ml-2 flex w-full items-center gap-0.5 [&>button]:p-2",
            "sm:pointer-fine:absolute sm:pointer-fine:right-7 sm:pointer-fine:top-3 sm:pointer-fine:ml-0 sm:pointer-fine:w-auto sm:pointer-fine:opacity-0 sm:pointer-fine:[&>button]:p-0.5",
            "sm:pointer-fine:focus-within:opacity-100 sm:pointer-fine:group-hover/part:opacity-100",
            EDIT_ONLY,
          )}
          style={{ backgroundColor: DISCORD.embed }}
        >
          {sortable && (
            <button
              ref={setActivatorNodeRef}
              type="button"
              aria-label={`Move ${name}`}
              title="Drag to reorder"
              disabled={disabled}
              className={cn(PART_BUTTON, "cursor-grab touch-none active:cursor-grabbing")}
              {...attributes}
              {...listeners}
            >
              <GripVertical className="size-3.5" />
            </button>
          )}
          {!item.description && !describing && (
            <button type="button" aria-label={`Describe ${name}`} title="Add a description" disabled={disabled} onClick={() => setDescribing(true)} className={PART_BUTTON}>
              <TextInitial className="size-3.5" />
            </button>
          )}
          <button
            type="button"
            aria-label={`Show ${name} open from the start`}
            title={item.expanded ? "Open when the message arrives" : "Closed when the message arrives"}
            aria-pressed={item.expanded}
            disabled={disabled}
            onClick={() => {
              onChange({ expanded: !item.expanded });
              onOpenChange(!item.expanded);
            }}
            className={cn(PART_BUTTON, item.expanded && "text-white")}
          >
            <ListChevronsUpDown className="size-3.5" />
          </button>
          <button type="button" aria-label={`Remove ${name}`} title="Remove part" disabled={disabled} onClick={onRemove} className={PART_BUTTON}>
            <X className="size-3.5" />
          </button>
        </div>

        <button
          type="button"
          aria-label={name}
          aria-expanded={open}
          aria-controls={contentId}
          onClick={() => onOpenChange(!open)}
          className="shrink-0 rounded text-[#dbdee1] outline-none hover:text-white focus-visible:ring-2 focus-visible:ring-[#5865f2]"
        >
          <ChevronRight className={cn("size-5 transition-transform motion-reduce:transition-none", open && "rotate-90")} />
        </button>
      </div>

      <div id={contentId} hidden={!open}>
        <InlineText
          value={item.text}
          onChange={(text) => onChange({ text })}
          onCaret={(caret) => onCaret("text", caret)}
          variables={variables}
          placeholder="What folds out"
          aria-label="Fold-out text"
          onLinkShortcut={onLinkShortcut}
          multiline
          disabled={disabled}
          className="mt-1.5 leading-[1.375]"
        />
      </div>
    </div>
  );
}
