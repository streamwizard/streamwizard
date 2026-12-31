"use client";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@repo/ui";
import { getStep } from "@repo/workflows/catalog/registry";
import { addedTypes } from "@repo/workflows/definition/ready-made-steps";
import { ArrowRight, Check, type LucideIcon, RotateCcw, Save } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";
import { useBuilderOptions } from "./builder-options";

const NOTHING: string[] = [];

/** What they did, with the name of the step as it is on the card. */
function whatChanged(added: string[]): string {
  const step = added[0] ? getStep(added[0]) : undefined;
  if (step?.kind === "trigger") return "You picked something else to start it.";
  if (!step) return "You added a step.";
  return added.length === 1 ? `You added "${step.label}".` : `You added "${step.label}" and more.`;
}

function Point({ icon: Icon, title, children }: { icon: LucideIcon; title: string; children: ReactNode }) {
  return (
    <li className="flex gap-3">
      <Icon className="text-muted-foreground mt-0.5 size-4 shrink-0" aria-hidden />
      <div>
        <p className="font-medium">{title}</p>
        <p className="text-muted-foreground">{children}</p>
      </div>
    </li>
  );
}

function Count({ label, count, max }: { label: string; count: number; max: number }) {
  return (
    <div className="flex-1 text-center">
      <p className="text-muted-foreground text-xs">{label}</p>
      <p className="text-lg font-semibold tabular-nums">
        {count} of {max}
      </p>
    </div>
  );
}

/**
 * Opens the moment a ready-made workflow gets more than it came with: saved like
 * that it is the streamer's own and counts towards the plan. Undo takes back
 * what they just did. After "Make it my own" it stays away, until what they
 * added is gone and something is added again.
 */
export function OwnWorkflowDialog() {
  const { readyMade } = useBuilderOptions();
  const definition = useWorkflowBuilderStore((s) => s.definition);
  const undo = useWorkflowBuilderStore((s) => s.undo);
  const [isSeen, setSeen] = useState(false);
  const added = readyMade ? addedTypes(definition, readyMade.steps) : NOTHING;
  if (isSeen && added.length === 0) setSeen(false);
  // What it said stays there while the window fades out after an undo.
  const [change, setChange] = useState("");
  const latest = added.length > 0 ? whatChanged(added) : change;
  if (latest !== change) setChange(latest);
  if (!readyMade) return null;

  const { count, max } = readyMade;
  const hasRoom = count < max;

  return (
    <AlertDialog open={added.length > 0 && !isSeen} onOpenChange={(open) => !open && setSeen(true)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle data-record="true">{hasRoom ? "This becomes your own workflow" : "You have no room for this"}</AlertDialogTitle>
          <AlertDialogDescription data-record="true">
            {latest}{" "}
            {hasRoom
              ? "That's more than the ready-made workflow, so it will count as one of your own."
              : `That makes it your own workflow, and you already have ${count} of ${max}. You can't save it like this.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {hasRoom && (
          <div className="bg-muted/50 flex items-center rounded-md border p-3" data-record="true">
            <Count label="Your workflows now" count={count} max={max} />
            <ArrowRight className="text-muted-foreground size-4 shrink-0" aria-hidden />
            <Count label="After you save" count={count + 1} max={max} />
          </div>
        )}
        <ul className="space-y-3 text-sm" data-record="true">
          <Point icon={Check} title="What you can always change">
            Texts, settings and the order. Taking steps out is fine too. Then it stays ready-made and doesn&apos;t count.
          </Point>
          {hasRoom ? (
            <>
              <Point icon={Save} title="It only counts once you save">
                Until then you can still undo it.
              </Point>
              <Point icon={RotateCcw} title="Want the ready-made one back later?">
                Delete this workflow. Its command goes too. Then add the ready-made one again on the Commands page.
              </Point>
            </>
          ) : (
            <Point icon={Save} title="Want to keep it anyway?">
              Delete one of your other workflows first. Then you can save this one.
            </Point>
          )}
        </ul>
        <AlertDialogFooter>
          {hasRoom ? (
            <>
              <AlertDialogCancel onClick={undo}>Undo</AlertDialogCancel>
              <AlertDialogAction>Make it my own</AlertDialogAction>
            </>
          ) : (
            <>
              <AlertDialogCancel>Keep editing</AlertDialogCancel>
              <AlertDialogAction onClick={undo}>Undo</AlertDialogAction>
            </>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
