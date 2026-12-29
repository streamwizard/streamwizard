"use client";

import { memo, useCallback, useId, useMemo, useRef } from "react";
import { ArrowDown, ArrowUp, ChevronDown, Plus } from "lucide-react";
import { Button } from "@repo/ui";
import { SortableList, type SortableMove } from "@repo/ui/components/sortable-list";
import { cn } from "@/lib/utils";
import { useSectionActions, type SectionActions } from "@/hooks/use-section-actions";
import { changeSection, LIMITS, type DraftSection } from "@/lib/cms/draft";
import { ADD_SECTION_MARK, checkFieldMark, SECTION_TITLE_MARK, sectionMark } from "@/lib/cms/editor/dom-marks";
import { moveSection } from "@/lib/cms/editor/sections";
import { END } from "@/lib/cms/revisions/live-marks";
import { FieldError, fieldState } from "../form-field";
import { useSectionChecks } from "./checks/field-checks";
import { TooLong } from "./counter";
import { useOverview, useWordCounts } from "./overview-context";
import { EditButton, Input } from "./lockable";
import { SectionMarks } from "./live-marks/section-marks";
import { TextMarks } from "./live-marks/text-marks";
import { RichTextEditor } from "./rich-text-editor";
import { SectionMenu } from "./sections/section-menu";

type SectionChange = Partial<Pick<DraftSection, "title" | "body">>;

interface SectionListProps {
  sections: DraftSection[];
  /**
   * Takes an update, not a new list: several sections can change in one go
   * (find and replace), and each change has to build on the last.
   */
  onChange: (update: (sections: DraftSection[]) => DraftSection[]) => void;
  /** Ids of the folded sections. */
  folded: string[];
  onFold: (update: (folded: string[]) => string[]) => void;
  readOnly: boolean;
}

/**
 * Memoised, because a key press in one section renders the whole list. The
 * callbacks take the section's id and stay the same between renders: one that
 * closed over the list would put back the text from when this card last rendered.
 */
const SectionCard = memo(function SectionCard({
  section,
  index,
  words,
  folded,
  isLast,
  full,
  readOnly,
  titleError,
  onFold,
  onMove,
  onChange,
  onLeaveTitle,
  actions,
}: {
  section: DraftSection;
  index: number;
  words: number;
  folded: boolean;
  isLast: boolean;
  /** The guide has as many sections as it can hold. */
  full: boolean;
  readOnly: boolean;
  titleError: string | null;
  onFold: (id: string) => void;
  /** Drag does the same thing; this keeps it reachable from the keyboard. */
  onMove: (id: string, by: -1 | 1) => void;
  /** Only what changed: title and text can change in one go, before this card renders again. */
  onChange: (id: string, change: SectionChange) => void;
  onLeaveTitle: (id: string) => void;
  actions: SectionActions;
}) {
  const uid = useId();
  const { id } = section;
  const changeBody = useCallback((body: DraftSection["body"]) => onChange(id, { body }), [onChange, id]);
  return (
    <div className="relative space-y-3 pt-3" {...sectionMark(id, folded)}>
      <SectionMarks of={id} folded={folded} />
      <div className="flex items-center gap-2">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-11 shrink-0 md:size-8"
          aria-expanded={!folded}
          aria-controls={`${uid}-body`}
          aria-label={folded ? `Unfold section ${index + 1}` : `Fold section ${index + 1}`}
          onClick={() => onFold(id)}
        >
          <ChevronDown className={cn("transition-transform motion-reduce:transition-none", folded && "-rotate-90")} />
        </Button>
        <span className="w-6 shrink-0 text-sm font-medium text-muted-foreground tabular-nums">{index + 1}.</span>
        <Input
          id={`${uid}-title`}
          value={section.title}
          {...fieldState(`${uid}-title`, section.title.length > LIMITS.sectionTitle || titleError !== null)}
          placeholder="Section title (an H2 on the page)"
          aria-label={`Section ${index + 1} title`}
          {...SECTION_TITLE_MARK}
          className="h-11 scroll-mt-4 text-lg font-semibold md:text-lg"
          onChange={(event) => onChange(id, { title: event.target.value })}
          onBlur={() => onLeaveTitle(id)}
        />
        <span className="hidden w-20 shrink-0 text-right text-xs text-muted-foreground tabular-nums sm:block">
          {words} {words === 1 ? "word" : "words"}
        </span>
        <EditButton
          type="button"
          variant="ghost"
          size="icon"
          className="size-11 md:size-8"
          disabled={index === 0}
          onClick={() => onMove(id, -1)}
          aria-label={`Move section ${index + 1} up`}
        >
          <ArrowUp />
        </EditButton>
        <EditButton
          type="button"
          variant="ghost"
          size="icon"
          className="size-11 md:size-8"
          disabled={isLast}
          onClick={() => onMove(id, 1)}
          aria-label={`Move section ${index + 1} down`}
        >
          <ArrowDown />
        </EditButton>
        <SectionMenu
          section={section}
          number={index + 1}
          words={words}
          full={full}
          onAdd={(where) => actions.addNextTo(id, where)}
          onDuplicate={() => actions.duplicate(id)}
          onDelete={() => actions.remove(id)}
        />
      </div>
      <FieldError id={`${uid}-title`}>{titleError}</FieldError>
      <TooLong id={`${uid}-title`} value={section.title} max={LIMITS.sectionTitle} />
      {/* Folded text stays mounted: its editor keeps its undo history and the outline still finds its headings. */}
      <div id={`${uid}-body`} hidden={folded} className="relative">
        <RichTextEditor
          initial={section.body}
          onChange={changeBody}
          placeholder="Write this step. Use H3 for sub-steps."
          label={`Section ${index + 1} text`}
          section={index}
          readOnly={readOnly}
        />
        <TextMarks of={id} section={index} />
      </div>
    </div>
  );
});

/** A guide's chapters, in order. Each one is an H2 on the page with its own text. */
export const SectionList = memo(function SectionList({ sections, onChange, folded, onFold, readOnly }: SectionListProps) {
  const { toc } = useOverview();
  const { sectionWords } = useWordCounts();
  const { errorOf, leave } = useSectionChecks();
  // A copied section's headings get other links than these.
  const anchors = useMemo(() => toc.map((entry) => entry.anchor), [toc]);
  const root = useRef<HTMLDivElement>(null);
  const actions = useSectionActions(root, sections, onChange, anchors, readOnly);
  const full = sections.length >= LIMITS.sections;
  const fold = useCallback(
    (id: string) => onFold((now) => (now.includes(id) ? now.filter((other) => other !== id) : [...now, id])),
    [onFold],
  );
  const move = useCallback((id: string, by: -1 | 1) => onChange((current) => moveSection(current, id, by)), [onChange]);
  const change = useCallback(
    (id: string, changed: SectionChange) => onChange((current) => changeSection(current, id, changed)),
    [onChange],
  );
  const count = sections.length;
  // The same function while only text changes, so the list renders one row for it.
  const card = useCallback(
    (section: DraftSection, _move: SortableMove, index: number) => (
      <SectionCard
        section={section}
        index={index}
        words={sectionWords[index] ?? 0}
        folded={folded.includes(section.id)}
        isLast={index === count - 1}
        full={full}
        readOnly={readOnly}
        titleError={errorOf(section.id, index)}
        onFold={fold}
        onMove={move}
        onChange={change}
        onLeaveTitle={leave}
        actions={actions}
      />
    ),
    [sectionWords, folded, count, full, readOnly, errorOf, fold, move, change, leave, actions],
  );

  return (
    <div ref={root} className="space-y-3">
      {/* Drag to reorder, or the arrows on each section: the same move either way. */}
      <SortableList
        id="guide-sections"
        items={sections}
        onReorder={(next) => onChange(() => next)}
        disabled={readOnly}
        itemLabel={(section) => section.title.trim() || "this section"}
        className="space-y-5"
        handleClassName="self-start"
      >
        {card}
      </SortableList>
      <div {...checkFieldMark("sections")} className="relative">
        <SectionMarks of={END} />
        <EditButton
          type="button"
          variant="outline"
          className="h-11 md:h-9"
          disabled={full}
          {...ADD_SECTION_MARK}
          onClick={actions.addLast}
        >
          <Plus aria-hidden />
          Add section
        </EditButton>
      </div>
    </div>
  );
});
