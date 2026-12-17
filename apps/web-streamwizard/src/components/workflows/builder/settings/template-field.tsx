"use client";

import { listVariables, type WorkflowVariable } from "@repo/workflows/definition/variables";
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
  Textarea,
} from "@repo/ui";
import { Braces } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";

type TemplateFieldProps = {
  id: string;
  value: string;
  placeholder?: string;
  onChange(value: string): void;
};

const TOKEN = /\{\{\s*([A-Za-z0-9_.-]{1,200})\s*(?:\|[^}]*)?\}\}/g;

function groupBySource(variables: WorkflowVariable[]): [string, WorkflowVariable[]][] {
  const groups = new Map<string, WorkflowVariable[]>();
  for (const variable of variables) groups.set(variable.source, [...(groups.get(variable.source) ?? []), variable]);
  return [...groups.entries()];
}

/** Shows the text with each `{{ value }}` as its label, so the streamer reads "Thanks [Raider's name]!". */
function Preview({ value, labels }: { value: string; labels: Map<string, string> }) {
  const parts: React.ReactNode[] = [];
  let last = 0;
  for (const match of value.matchAll(TOKEN)) {
    const index = match.index ?? 0;
    parts.push(value.slice(last, index));
    const label = labels.get(match[1] ?? "");
    parts.push(
      <span
        key={index}
        className={label ? "bg-primary/10 text-primary rounded px-1" : "rounded bg-red-500/10 px-1 text-red-600"}
      >
        {label ?? "unknown value"}
      </span>,
    );
    last = index + match[0].length;
  }
  if (last === 0) return null;
  parts.push(value.slice(last));
  return <p className="text-muted-foreground text-xs leading-relaxed">{parts}</p>;
}

/** Text with values from the event or earlier steps, picked from a list instead of typed. */
export function TemplateField({ id, value, placeholder, onChange }: TemplateFieldProps) {
  const definition = useWorkflowBuilderStore((s) => s.definition);
  const variables = useMemo(() => listVariables(definition), [definition]);
  const labels = useMemo(() => new Map(variables.map((v) => [v.path, v.label])), [variables]);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);

  function insert(path: string) {
    const el = ref.current;
    const token = `{{ ${path} }}`;
    const start = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? value.length;
    onChange(value.slice(0, start) + token + value.slice(end));
    setOpen(false);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(start + token.length, start + token.length);
    });
  }

  return (
    <div className="space-y-1.5">
      <Textarea id={id} ref={ref} value={value} placeholder={placeholder} rows={3} onChange={(e) => onChange(e.target.value)} />
      <div className="flex items-start justify-between gap-2">
        <Preview value={value} labels={labels} />
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <Button type="button" variant="outline" size="sm" className="ml-auto shrink-0">
              <Braces className="h-3.5 w-3.5" /> Insert value
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-72 p-0" align="end">
            <Command>
              <CommandInput placeholder="Search values" />
              <CommandList>
                <CommandEmpty>Nothing matches that.</CommandEmpty>
                {groupBySource(variables).map(([source, group]) => (
                  <CommandGroup key={source} heading={source}>
                    {group.map((variable) => (
                      <CommandItem key={variable.path} value={`${variable.label} ${variable.path}`} onSelect={() => insert(variable.path)}>
                        {variable.label}
                      </CommandItem>
                    ))}
                  </CommandGroup>
                ))}
              </CommandList>
            </Command>
          </PopoverContent>
        </Popover>
      </div>
    </div>
  );
}
