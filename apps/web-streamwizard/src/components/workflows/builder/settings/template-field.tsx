"use client";

import { listVariables } from "@repo/workflows/definition/variables";
import {
  Button,
  Command,
  CommandEmpty,
  CommandGroup,
  CommandItem,
  CommandList,
  Popover,
  PopoverAnchor,
  PopoverContent,
} from "@repo/ui";
import { AtSign } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";
import { type MentionState, TemplateEditor, type TemplateEditorHandle } from "./template-editor";
import { rankValues } from "./value-mention";

type TemplateFieldProps = {
  id: string;
  value: string;
  placeholder?: string;
  onChange(value: string): void;
};

/**
 * Text with values from the event or earlier steps, shown as pills. Typing
 * "@" opens the list under it, narrowed as the streamer keeps typing, like a
 * mention in Discord; arrows move, Enter or Tab picks, Escape leaves the text.
 */
export function TemplateField({ id, value, placeholder, onChange }: TemplateFieldProps) {
  const definition = useWorkflowBuilderStore((s) => s.definition);
  const variables = useMemo(() => listVariables(definition), [definition]);
  const labels = useMemo(() => new Map(variables.map((v) => [v.path, v.label])), [variables]);
  const editor = useRef<TemplateEditorHandle>(null);
  const [mention, setMention] = useState<MentionState>(null);
  const [active, setActive] = useState<string>("");

  const matches = useMemo(() => (mention ? rankValues(variables, mention.query) : []), [variables, mention]);
  // Nothing matches: the "@" is just text (a chat "@someone"), so the list stays shut.
  const open = mention !== null && matches.length > 0;
  const activePath = matches.some((m) => m.path === active) ? active : (matches[0]?.path ?? "");

  function onMention(next: MentionState) {
    setMention(next);
    if (next?.query !== mention?.query) setActive("");
  }

  function pick(path: string) {
    editor.current?.insertValue(path);
  }

  function onMentionKey(key: string): boolean {
    if (!open) return false;
    const index = matches.findIndex((m) => m.path === activePath);
    if (key === "ArrowDown" || key === "ArrowUp") {
      const step = key === "ArrowDown" ? 1 : -1;
      setActive(matches[(index + step + matches.length) % matches.length]?.path ?? "");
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
          labels={labels}
          onChange={onChange}
          onMention={onMention}
          onMentionKey={onMentionKey}
        />
        <div className="flex items-start justify-between gap-2">
          <p className="text-muted-foreground text-xs">Type @ to add a value, like the raider's name.</p>
          <Button type="button" variant="outline" size="sm" className="shrink-0" onClick={() => editor.current?.startMention()}>
            <AtSign className="h-3.5 w-3.5" /> Insert value
          </Button>
        </div>
      </div>
      <PopoverContent
        className="w-72 p-0"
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
            <CommandGroup heading={mention?.query ? `Values matching "${mention.query}"` : "Values"}>
              {matches.map((variable) => (
                <CommandItem key={variable.path} value={variable.path} onSelect={pick}>
                  <span className="truncate">{variable.label}</span>
                  <span className="text-muted-foreground ml-auto shrink-0 text-xs">{variable.source}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
