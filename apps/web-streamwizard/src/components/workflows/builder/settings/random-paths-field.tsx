"use client";

import { nextPathId } from "@repo/workflows/conditions/paths";
import { MAX_RANDOM_PATHS, MIN_RANDOM_PATHS, pathShares, storedRandomPaths } from "@repo/workflows/conditions/random-split";
import { Button, Input } from "@repo/ui";
import { Plus, X } from "lucide-react";
import { toast } from "sonner";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";

type EditablePath = { id: string; name: string; weight: number };

type RandomPathsFieldProps = {
  id: string;
  value: unknown;
  onChange(paths: EditablePath[]): void;
};

/** "Random split": each path's name and weight, with the share it gets at the side. */
export function RandomPathsField({ id, value, onChange }: RandomPathsFieldProps) {
  const undo = useWorkflowBuilderStore((s) => s.undo);
  const paths = storedRandomPaths(Array.isArray(value) ? { paths: value } : {});
  const shares = pathShares(paths);

  const set = (index: number, patch: Partial<EditablePath>) => onChange(paths.map((p, i) => (i === index ? { ...p, ...patch } : p)));
  const remove = (index: number) => {
    onChange(paths.filter((_, i) => i !== index));
    toast("Path removed", { action: { label: "Undo", onClick: undo } });
  };

  return (
    <div className="space-y-2">
      <p className="text-muted-foreground text-xs" data-record="true">
        Each run takes one path at random. A bigger weight is taken more often.
      </p>
      {paths.map((path, index) => (
        <div key={path.id} className="flex items-center gap-2">
          <Input
            id={index === 0 ? id : undefined}
            aria-label="Path name"
            className="min-w-0 flex-1"
            value={path.name}
            maxLength={40}
            placeholder="Name this path"
            onChange={(e) => set(index, { name: e.target.value })}
          />
          <Input
            aria-label="Weight"
            type="number"
            min={1}
            max={100}
            className="w-20"
            value={path.weight || ""}
            onChange={(e) => set(index, { weight: Math.min(100, Math.max(0, Math.trunc(Number(e.target.value) || 0))) })}
          />
          <span className="text-muted-foreground w-10 text-right text-xs tabular-nums">{shares[index]}%</span>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            disabled={paths.length <= MIN_RANDOM_PATHS}
            onClick={() => remove(index)}
            aria-label="Remove path"
          >
            <X className="h-4 w-4" />
          </Button>
        </div>
      ))}
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={paths.length >= MAX_RANDOM_PATHS}
        onClick={() => onChange([...paths, { id: nextPathId(paths), name: `Path ${String.fromCharCode(65 + paths.length)}`, weight: 50 }])}
      >
        <Plus className="h-4 w-4" /> Add a path
      </Button>
    </div>
  );
}
