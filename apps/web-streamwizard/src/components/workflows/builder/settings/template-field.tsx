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
  PopoverAnchor,
  PopoverContent,
  PopoverTrigger,
} from "@repo/ui";
import { Braces } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";
import { TemplateEditor, type TemplateEditorHandle } from "./template-editor";

type TemplateFieldProps = {
  id: string;
  value: string;
  placeholder?: string;
  onChange(value: string): void;
};

function groupBySource(variables: WorkflowVariable[]): [string, WorkflowVariable[]][] {
  const groups = new Map<string, WorkflowVariable[]>();
  for (const variable of variables) groups.set(variable.source, [...(groups.get(variable.source) ?? []), variable]);
  return [...groups.entries()];
}

/** Text with values from the event or earlier steps, picked from a list and shown as chips. */
export function TemplateField({ id, value, placeholder, onChange }: TemplateFieldProps) {
  const definition = useWorkflowBuilderStore((s) => s.definition);
  const variables = useMemo(() => listVariables(definition), [definition]);
  const labels = useMemo(() => new Map(variables.map((v) => [v.path, v.label])), [variables]);
  const [open, setOpen] = useState(false);
  const editor = useRef<TemplateEditorHandle>(null);

  function insert(path: string) {
    setOpen(false);
    // After the popover hands focus back, so the chip lands at the caret.
    requestAnimationFrame(() => editor.current?.insertValue(path));
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <div className="space-y-1.5">
        <PopoverAnchor asChild>
          <div>
            <TemplateEditor
              ref={editor}
              id={id}
              value={value}
              placeholder={placeholder}
              labels={labels}
              onChange={onChange}
              onRequestValue={() => setOpen(true)}
            />
          </div>
        </PopoverAnchor>
        <div className="flex justify-between gap-2">
          <p className="text-muted-foreground text-xs">Type {"{"} or use Insert value to add a value.</p>
          <PopoverTrigger asChild>
            <Button type="button" variant="outline" size="sm" className="shrink-0">
              <Braces className="h-3.5 w-3.5" /> Insert value
            </Button>
          </PopoverTrigger>
        </div>
      </div>
      <PopoverContent className="w-72 p-0" align="start" onCloseAutoFocus={(e) => e.preventDefault()}>
        <Command>
          <CommandInput placeholder="Search values" />
          <CommandList>
            <CommandEmpty>Nothing matches that.</CommandEmpty>
            {groupBySource(variables).map(([source, group]) => (
              <CommandGroup key={source} heading={source}>
                {group.map((variable) => (
                  <CommandItem
                    key={variable.path}
                    value={`${variable.label} ${variable.path}`}
                    onSelect={() => insert(variable.path)}
                  >
                    {variable.label}
                  </CommandItem>
                ))}
              </CommandGroup>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
