"use client";

import { Button, Input, Label, Switch } from "@repo/ui";
import type { TryItValues } from "@repo/workflows/try-it";
import { ArrowLeft, History, Undo2 } from "lucide-react";
import Link from "next/link";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";
import { TryItButton } from "./try-it-button";

type BuilderHeaderProps = {
  stepCount: number;
  maxSteps: number;
  enabled: boolean;
  busy: boolean;
  onSave(): void;
  onToggle(enabled: boolean): void;
  onTry(values: TryItValues): void;
  showHistory: boolean;
  onToggleHistory(): void;
};

/** Name, "12 of 20 steps", the on/off switch, Try it and Save. */
export function BuilderHeader({ stepCount, maxSteps, enabled, busy, onSave, onToggle, onTry, showHistory, onToggleHistory }: BuilderHeaderProps) {
  const name = useWorkflowBuilderStore((s) => s.name);
  const setName = useWorkflowBuilderStore((s) => s.setName);
  const dirty = useWorkflowBuilderStore((s) => s.dirty);
  const canUndo = useWorkflowBuilderStore((s) => s.past.length > 0);
  const undo = useWorkflowBuilderStore((s) => s.undo);

  return (
    <header className="flex flex-wrap items-center gap-3 border-b px-4 py-3">
      <Button asChild variant="ghost" size="icon" aria-label="Back to workflows">
        <Link href="/dashboard/workflows">
          <ArrowLeft className="h-4 w-4" />
        </Link>
      </Button>
      <Input
        value={name}
        maxLength={100}
        onChange={(e) => setName(e.target.value)}
        className="h-9 max-w-xs font-medium"
        aria-label="Workflow name"
      />
      <span className={stepCount > maxSteps ? "text-sm text-red-600" : "text-muted-foreground text-sm"} data-record="true">
        {stepCount} of {maxSteps} steps
      </span>

      <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
        <Button type="button" variant="ghost" size="icon" disabled={!canUndo} onClick={undo} aria-label="Undo (Ctrl+Z)">
          <Undo2 className="h-4 w-4" />
        </Button>
        {/* Only the icon on a phone, so the whole row fits next to Save. */}
        <Button type="button" variant={showHistory ? "secondary" : "ghost"} size="sm" onClick={onToggleHistory} aria-label="History">
          <History className="h-4 w-4" /> <span className="hidden sm:inline">History</span>
        </Button>
        <div className="flex items-center gap-2 px-2">
          <Switch id="workflow-enabled" checked={enabled} disabled={busy} onCheckedChange={onToggle} />
          <Label htmlFor="workflow-enabled" className="text-sm" data-record="true">
            {enabled ? "On" : "Off"}
          </Label>
        </div>
        <TryItButton disabled={busy} onRun={onTry} />
        <Button type="button" disabled={busy || !dirty} onClick={onSave}>
          {dirty ? "Save" : "Saved"}
        </Button>
      </div>
    </header>
  );
}
