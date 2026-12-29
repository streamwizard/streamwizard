"use client";

import { Button, Command, CommandEmpty, CommandList, Popover, PopoverAnchor, PopoverContent } from "@repo/ui";
import { AtSign } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { OptionItems, type PickerOption, POPUP_CLASS } from "./option-picker";
import { type MentionState, type OpenValue, TemplateEditor, type TemplateEditorHandle } from "./template-editor";
import { hasValueThatCanBeEmpty } from "./template-segments";
import { ValueFallback } from "./value-fallback";

type TextWithValuesProps = {
  id: string;
  value: string;
  placeholder?: string;
  /** Its name for a screen reader, when no label with the id `<id>-label` is next to it. */
  label?: string;
  /** Value path to label, for the pills. */
  labels: Map<string, string>;
  /** The values that match what is typed after the "@", in the order the list shows them. */
  matchesFor(query: string): PickerOption[];
  onChange(value: string): void;
};

/**
 * Text with values in it, shown as pills. Typing "@" opens the list under it,
 * narrowed as the streamer keeps typing, like a mention in Discord; arrows
 * move, Enter or Tab picks, Escape leaves the text. Tapping a value asks what
 * to say when it's empty.
 */
export function TextWithValues({ id, value, placeholder, label, labels, matchesFor, onChange }: TextWithValuesProps) {
  const editor = useRef<TemplateEditorHandle>(null);
  const [mention, setMention] = useState<MentionState>(null);
  const [active, setActive] = useState<string>("");
  const [openValue, setOpenValue] = useState<OpenValue | null>(null);

  const matches = useMemo(() => (mention ? matchesFor(mention.query) : []), [mention, matchesFor]);
  // Nothing matches: the "@" is just text (a chat "@someone"), so the list stays shut.
  const open = mention !== null && matches.length > 0;
  const activePath = matches.some((m) => m.value === active) ? active : (matches[0]?.value ?? "");
  // Where the "@" is on screen. Not an element at that place: in a window, "fixed" counts from the window.
  const anchor = useMemo(() => ({ current: { getBoundingClientRect: () => mention?.rect ?? new DOMRect() } }), [mention]);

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
        {mention && <PopoverAnchor virtualRef={anchor} />}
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
