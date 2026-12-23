"use client";

import type { Condition } from "@repo/workflows/conditions/evaluate";
import { MAX_PATHS, nextPathId, OTHERWISE_LABEL } from "@repo/workflows/conditions/paths";
import { Button, Input, Label } from "@repo/ui";
import { ArrowDown, ArrowUp, Plus, X } from "lucide-react";
import { toast } from "sonner";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";
import { ConditionField } from "./condition-field";

type EditablePath = { id: string; name: string; when?: Condition };

type PathsFieldProps = {
  id: string;
  value: unknown;
  onChange(paths: EditablePath[]): void;
};

function readPaths(value: unknown): EditablePath[] {
  if (!Array.isArray(value)) return [];
  return value.filter((p): p is EditablePath => !!p && typeof p === "object" && typeof (p as EditablePath).id === "string");
}

/** "Choose a path": the named paths in the order they're checked, each with its own checks, then Otherwise. */
export function PathsField({ id, value, onChange }: PathsFieldProps) {
  const undo = useWorkflowBuilderStore((s) => s.undo);
  const paths = readPaths(value);

  const set = (index: number, patch: Partial<EditablePath>) => onChange(paths.map((p, i) => (i === index ? { ...p, ...patch } : p)));
  const move = (index: number, by: -1 | 1) => {
    const next = [...paths];
    const [path] = next.splice(index, 1);
    if (path) next.splice(index + by, 0, path);
    onChange(next);
  };
  const remove = (index: number) => {
    onChange(paths.filter((_, i) => i !== index));
    toast("Path removed", { action: { label: "Undo", onClick: undo } });
  };

  return (
    <div className="space-y-3">
      <p className="text-muted-foreground text-xs">Checked from the top. The first path that matches is taken.</p>
      {paths.map((path, index) => (
        <div key={path.id} className="space-y-2 rounded-lg border p-3">
          <div className="flex items-center gap-1">
            <Input
              id={index === 0 ? id : undefined}
              aria-label="Path name"
              className="min-w-0 flex-1"
              value={path.name}
              maxLength={40}
              placeholder="Name this path"
              onChange={(e) => set(index, { name: e.target.value })}
            />
            <Button type="button" variant="ghost" size="icon" disabled={index === 0} onClick={() => move(index, -1)} aria-label="Move up">
              <ArrowUp className="h-4 w-4" />
            </Button>
            <Button type="button" variant="ghost" size="icon" disabled={index === paths.length - 1} onClick={() => move(index, 1)} aria-label="Move down">
              <ArrowDown className="h-4 w-4" />
            </Button>
            <Button type="button" variant="ghost" size="icon" disabled={paths.length === 1} onClick={() => remove(index)} aria-label="Remove this path">
              <X className="h-4 w-4" />
            </Button>
          </div>
          <Label className="text-muted-foreground text-xs">Take this path when</Label>
          <ConditionField value={path.when} onChange={(when) => set(index, { when })} />
        </div>
      ))}
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={paths.length >= MAX_PATHS}
        onClick={() => onChange([...paths, { id: nextPathId(paths), name: `Path ${paths.length + 1}`, when: { all: [] } }])}
      >
        <Plus className="h-3.5 w-3.5" /> Add a path
      </Button>
      <p className="text-muted-foreground text-xs">
        <span className="text-foreground font-medium">{OTHERWISE_LABEL}</span>: when no path above matches.
        {paths.length >= MAX_PATHS && ` That's the most paths one step can have (${MAX_PATHS}).`}
      </p>
    </div>
  );
}
