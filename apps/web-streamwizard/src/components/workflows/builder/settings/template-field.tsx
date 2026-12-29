"use client";

import { listVariables, pickableVariables, variablesForField } from "@repo/workflows/definition/variables";
import { groupedValueOptions } from "@/lib/workflows/value-groups";
import { Button, Command, CommandEmpty, CommandList, Popover, PopoverAnchor, PopoverContent } from "@repo/ui";
import { AtSign } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";
import { OptionItems, POPUP_CLASS } from "./option-picker";
import { type MentionState, type OpenValue, TemplateEditor, type TemplateEditorHandle } from "./template-editor";
import { hasValueThatCanBeEmpty } from "./template-segments";
import { ValueFallback } from "./value-fallback";
import { rankValues } from "./value-mention";

type TemplateFieldProps = {
  id: string;
  value: string;
  placeholder?: string;
  /** Its name for a screen reader, when no label with the id `<id>-label` is next to it. */
  label?: string;
  /** It can use the step's own values too (`FieldDef.ownValues`). */
  ownValues?: boolean;
  onChange(value: string): void;
};

/**
 * Text with values from the event or earlier steps, shown as pills. Typing
 * "@" opens the list under it, narrowed as the streamer keeps typing, like a
 * mention in Discord; arrows move, Enter or Tab picks, Escape leaves the text.
 * Tapping a value asks what to say when it's empty.
 */
export function TemplateField({ id, value, placeholder, label, ownValues, onChange }: TemplateFieldProps) {
  const definition = useWorkflowBuilderStore((s) => s.definition);
  const variables = useMemo(() => listVariables(definition), [definition]);
  const labels = useMemo(() => new Map(variables.map((v) => [v.path, v.label])), [variables]);
  // The list offers what this step can use: the trigger's values and those of the steps before it.
  const selectedId = useWorkflowBuilderStore((s) => s.selectedId);
  const offered = useMemo(
    () => (selectedId ? variablesForField(definition, selectedId, { ownValues }) : variables),
    [definition, selectedId, variables, ownValues],
  );
  const editor = useRef<TemplateEditorHandle>(null);
  const [mention, setMention] = useState<MentionState>(null);
  const [active, setActive] = useState<string>("");
  const [openValue, setOpenValue] = useState<OpenValue | null>(null);

  // The matches, grouped by the step they come from, in the order the list shows them (so the arrows follow it).
  const matches = useMemo(
    () => (mention ? groupedValueOptions(rankValues(pickableVariables(offered), mention.query), definition) : []),
    [offered, mention, definition],
  );
  // Nothing matches: the "@" is just text (a chat "@someone"), so the list stays shut.
  const open = mention !== null && matches.length > 0;
  const activePath = matches.some((m) => m.value === active) ? active : (matches[0]?.value ?? "");

  function onMention(next: MentionState) {
    setMention(next);
    if (next?.query !== mention?.query) setActive("");
  }

  function pick(path: string) {
    editor.current?.insertValue(path);
  }

  function onMentionKey(key: string): boolean {
    if (!open) return false;
    const index = matches.findIndex((m) => m.value === activePath);
    if (key === "ArrowDown" || key === "ArrowUp") {
      const step = key === "ArrowDown" ? 1 : -1;
      setActive(matches[(index + step + matches.length) % matches.length]?.value ?? "");
      return true;
    }
    if (key === "Enter" || key === "Tab") {
      pick(activePath);
      return true;
    }
    if (key === "Escape") {
      editor.current?.closeMention();
      return true;
    }
    return false;
  }

  return (
    <Popover open={open}>
      <div className="space-y-1.5">
        {mention && (
          <PopoverAnchor asChild>
            <span
              aria-hidden
              className="pointer-events-none fixed"
              style={{ left: mention.rect.left, top: mention.rect.top, width: mention.rect.width, height: mention.rect.height }}
            />
          </PopoverAnchor>
        )}
        <TemplateEditor
          ref={editor}
          id={id}
          value={value}
          placeholder={placeholder}
          label={label}
          labels={labels}
          onChange={onChange}
          onOpenValue={setOpenValue}
          onMention={onMention}
          onMentionKey={onMentionKey}
        />
        <div className="flex items-start justify-between gap-2">
          <p className="text-muted-foreground text-xs">
            {hasValueThatCanBeEmpty(value) ? "Tap a value to pick what to say when it's empty." : "Type @ to add a value, like a name or a count."}
          </p>
          <Button type="button" variant="outline" size="sm" className="shrink-0" onClick={() => editor.current?.startMention()}>
            <AtSign className="h-3.5 w-3.5" /> Insert value
          </Button>
        </div>
        {openValue && (
          <ValueFallback
            value={openValue}
            onChange={(fallback) => editor.current?.setFallback(openValue, fallback)}
            onClose={(back) => {
              setOpenValue(null);
              if (back) editor.current?.leaveValue(openValue);
            }}
          />
        )}
      </div>
      <PopoverContent
        className={POPUP_CLASS}
        collisionPadding={8}
        side="bottom"
        align="start"
        // Focus stays in the text box: the streamer keeps typing to narrow the list.
        onOpenAutoFocus={(e) => e.preventDefault()}
        onCloseAutoFocus={(e) => e.preventDefault()}
        onMouseDown={(e) => e.preventDefault()}
        onEscapeKeyDown={() => editor.current?.closeMention()}
        onInteractOutside={() => setMention(null)}
      >
        <Command shouldFilter={false} value={activePath} onValueChange={setActive}>
          <CommandList>
            <CommandEmpty>Nothing matches that.</CommandEmpty>
            <OptionItems options={matches} onSelect={pick} />
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
