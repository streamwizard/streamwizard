"use client";

import { useId } from "react";
import { ArrowDown, ArrowUp, ChevronDown, Plus, Trash2 } from "lucide-react";
import { Button, Input } from "@repo/ui";
import { SortableList, type SortableMove } from "@repo/ui/components/sortable-list";
import { cn } from "@/lib/utils";
import { changeSection, emptyDoc, LIMITS, type DraftSection } from "@/lib/cms/draft";
import { ConfirmButton } from "../confirm-button";
import { fieldState } from "../form-field";
import { TooLong } from "./counter";
import { RichTextEditor } from "./rich-text-editor";

interface SectionListProps {
  sections: DraftSection[];
  /**
   * Takes an update, not a new list: several sections can change in one go
   * (find and replace), and each change has to build on the last.
   */
  onChange: (update: (sections: DraftSection[]) => DraftSection[]) => void;
  /** Word count of each section's text, in order. */
  words: number[];
  /** Ids of the folded sections. */
  folded: string[];
  onFold: (folded: string[]) => void;
  readOnly: boolean;
}

function SectionCard({
  section,
  index,
  words,
  folded,
  move,
  readOnly,
  onFold,
  onChange,
  onRemove,
}: {
  section: DraftSection;
  index: number;
  words: number;
  folded: boolean;
  /** Drag does the same thing; these keep it reachable from the keyboard. */
  move: SortableMove;
  readOnly: boolean;
  onFold: () => void;
  /** Only what changed: title and text can change in one go, before this card renders again. */
  onChange: (change: Partial<Pick<DraftSection, "title" | "body">>) => void;
  onRemove: () => void;
}) {
  const uid = useId();
  return (
    <div className="space-y-3 pt-3" data-section-id={section.id} data-folded={folded || undefined}>
      <div className="flex items-center gap-2">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-11 shrink-0 md:size-8"
          aria-expanded={!folded}
          aria-controls={`${uid}-body`}
          aria-label={folded ? `Unfold section ${index + 1}` : `Fold section ${index + 1}`}
          onClick={onFold}
        >
          <ChevronDown className={cn("transition-transform motion-reduce:transition-none", folded && "-rotate-90")} />
        </Button>
        <span className="w-6 shrink-0 text-sm font-medium text-muted-foreground tabular-nums">{index + 1}.</span>
        <Input
          id={`${uid}-title`}
          value={section.title}
          {...fieldState(`${uid}-title`, section.title.length > LIMITS.sectionTitle)}
          placeholder="Section title (an H2 on the page)"
          aria-label={`Section ${index + 1} title`}
          data-outline-section
          className="h-11 scroll-mt-32 text-lg font-semibold md:text-lg"
          onChange={(event) => onChange({ title: event.target.value })}
        />
        <span className="hidden w-20 shrink-0 text-right text-xs text-muted-foreground tabular-nums sm:block">
          {words} {words === 1 ? "word" : "words"}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-11 md:size-8"
          disabled={!move.up}
          onClick={move.up}
          aria-label={`Move section ${index + 1} up`}
        >
          <ArrowUp />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-11 md:size-8"
          disabled={!move.down}
          onClick={move.down}
          aria-label={`Move section ${index + 1} down`}
        >
          <ArrowDown />
        </Button>
        <ConfirmButton
          title={`Remove section ${index + 1}?`}
          description="Its text goes with it. You can get it back from Revisions."
          confirmLabel="Remove"
          onConfirm={onRemove}
        >
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-11 md:size-8"
            aria-label={`Remove section ${index + 1}`}
          >
            <Trash2 />
          </Button>
        </ConfirmButton>
      </div>
      <TooLong id={`${uid}-title`} value={section.title} max={LIMITS.sectionTitle} />
      {/* Folded text stays mounted: its editor keeps its undo history and the outline still finds its headings. */}
      <div id={`${uid}-body`} hidden={folded}>
        <RichTextEditor
          initial={section.body}
          onChange={(body) => onChange({ body })}
          placeholder="Write this step. Use H3 for sub-steps."
          label={`Section ${index + 1} text`}
          readOnly={readOnly}
        />
      </div>
    </div>
  );
}

/** A guide's chapters, in order. Each one is an H2 on the page with its own text. */
export function SectionList({ sections, onChange, words, folded, onFold, readOnly }: SectionListProps) {
  return (
    <div className="space-y-3">
      {/* Drag to reorder, or the arrows on each section: the same move either way. */}
      <SortableList
        id="guide-sections"
        items={sections}
        onReorder={(next) => onChange(() => next)}
        itemLabel={(section) => section.title.trim() || "this section"}
        className="space-y-5"
        handleClassName="self-start"
      >
        {(section, move) => {
          const index = sections.findIndex((other) => other.id === section.id);
          return (
            <SectionCard
              section={section}
              index={index}
              words={words[index] ?? 0}
              folded={folded.includes(section.id)}
              move={move}
              readOnly={readOnly}
              onFold={() =>
                onFold(folded.includes(section.id) ? folded.filter((id) => id !== section.id) : [...folded, section.id])
              }
              onChange={(change) => onChange((current) => changeSection(current, section.id, change))}
              onRemove={() => onChange((current) => current.filter((other) => other.id !== section.id))}
            />
          );
        }}
      </SortableList>
      <Button
        type="button"
        variant="outline"
        className="h-11 md:h-9"
        disabled={sections.length >= LIMITS.sections}
        onClick={() => {
          const added = { id: crypto.randomUUID(), title: "", anchor: null, body: emptyDoc() };
          onChange((current) => [...current, added]);
        }}
      >
        <Plus aria-hidden />
        Add section
      </Button>
    </div>
  );
}
