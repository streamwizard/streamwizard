"use client";

import { Handle, type NodeProps, Position } from "@xyflow/react";
import { KeyRound, Trash2 } from "lucide-react";
import { cn } from "@repo/ui";
import { getStep } from "@repo/workflows/catalog/registry";
import { canMoveStep } from "@repo/workflows/definition/edit";
import { listVariables } from "@repo/workflows/definition/variables";
import { useMemo } from "react";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";
import { StepIcon } from "@/components/shared/workflows/step-icon";
import { waitingNote } from "@/lib/workflows/waiting-note";
import { stepSummary, triggerWhenText } from "@/components/workflows/step-summary";
import { useBuilderOptions } from "../builder-options";
import { useBuilderStatus } from "../builder-status";
import { removeStepWithUndo } from "../remove-step";
import { conditionText } from "../settings/condition-text";
import { SegmentText, ValueText } from "@/components/shared/fields/value-pill";
import type { FlowNode } from "./layout";
import { MOVE_DRAG_TYPE } from "./use-step-drop";
import { StepOutcomeBubble, StepOutcomeMark, WaitingNote } from "./step-outcome";
import { flowCondition, isWaitingStep } from "@repo/workflows/catalog/flow";

const OUTCOME_RING: Record<string, string> = {
  ok: "ring-2 ring-emerald-500",
  failed: "ring-2 ring-red-500",
  skipped: "ring-2 ring-amber-500",
  rescheduled: "ring-2 ring-amber-500",
  waiting: "ring-2 ring-blue-500",
};

/** One step as a card: icon, name, a one-line summary, and what needs fixing, with a red dot. Click selects it; double-click opens its details; drag moves it to another +. */
export function StepNode({ data }: NodeProps<Extract<FlowNode, { type: "step" }>>) {
  const node = useWorkflowBuilderStore((s) => s.definition.nodes.find((n) => n.id === data.nodeId));
  const selected = useWorkflowBuilderStore((s) => s.selectedId === data.nodeId);
  const select = useWorkflowBuilderStore((s) => s.select);
  const openDetails = useWorkflowBuilderStore((s) => s.openDetails);
  const setDragging = useWorkflowBuilderStore((s) => s.setDragging);
  const setMoving = useWorkflowBuilderStore((s) => s.setMoving);
  const moving = useWorkflowBuilderStore((s) => s.movingId === data.nodeId);
  const movable = useWorkflowBuilderStore((s) => canMoveStep(s.definition, data.nodeId));
  const { issuesByNode, missingScopeNodes, outcomes } = useBuilderStatus();
  const definition = useWorkflowBuilderStore((s) => s.definition);
  const { values } = useBuilderOptions();
  const variables = useMemo(() => listVariables(definition, values), [definition, values]);
  const labels = useMemo(() => new Map(variables.map((v) => [v.path, v.label])), [variables]);
  if (!node) return null;

  const step = getStep(node.type);
  const isTrigger = step?.kind === "trigger";
  const issue = issuesByNode.get(node.id)?.[0]?.message;
  const outcome = outcomes.get(node.id);
  // The note beside the card goes away after a while; why it failed stays on the card.
  const failure = outcome?.outcome === "failed" ? (outcome.message ?? "This step didn't work.") : undefined;
  const waiting = outcome?.outcome === "waiting" ? waitingNote(node) : null;
  const whenText = isTrigger ? triggerWhenText(node.type, node.config) : undefined;

  const needsReconnect = missingScopeNodes.has(node.id);
  // "Only if" says what it checks. Its fields know the names the catalog's own summary can't.
  const condition = node.type === flowCondition.type ? conditionText(node.config.when, variables) : null;

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => select(node.id)}
        onDoubleClick={() => openDetails(node.id)}
        draggable={movable}
        onDragStart={(e) => {
          e.dataTransfer.setData(MOVE_DRAG_TYPE, node.id);
          e.dataTransfer.effectAllowed = "move";
          setDragging(node.type);
          setMoving(node.id);
        }}
        onDragEnd={() => {
          setDragging(null);
          setMoving(null);
        }}
        className={cn(
          "bg-card relative flex h-[76px] w-[280px] items-center gap-3 rounded-xl border px-3 text-left shadow-sm transition-colors",
          selected && "border-foreground",
          // nodrag/nopan: the card's own drag moves the step instead of panning the canvas.
          movable && "nodrag nopan cursor-grab active:cursor-grabbing",
          moving && "opacity-40",
          outcome && OUTCOME_RING[outcome.outcome],
        )}
      >
        {!isTrigger && <Handle type="target" position={Position.Top} className="!opacity-0" isConnectable={false} />}
        <div
          className={cn(
            "flex h-9 w-9 shrink-0 items-center justify-center rounded-lg",
            isTrigger ? "bg-primary text-primary-foreground" : "bg-muted",
          )}
        >
          <StepIcon name={step?.icon ?? ""} className="h-4 w-4" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-muted-foreground truncate text-xs">
            <span data-record="true">{isTrigger ? "When" : (step?.label ?? "Unknown step")}</span>
            {/* Its own element: the command is typed by the streamer, so replay masks it. */}
            {whenText && <span className="text-foreground/80 font-medium"> {whenText}</span>}
          </p>
          {/* A condition gets a second line, unless a note below needs the room. */}
          <p className={cn("text-sm font-medium", condition && !node.label && !failure && !issue && !needsReconnect ? "line-clamp-2 break-words" : "truncate")}>
            {node.label ??
              (condition ? (
                <SegmentText segments={condition} labels={labels} />
              ) : (
                <ValueText text={stepSummary(node.type, node.config)} labels={labels} />
              ))}
          </p>
          {failure || issue ? (
            <p className="truncate text-xs text-red-600" title={failure ?? issue}>
              {failure ?? issue}
            </p>
          ) : (
            needsReconnect && (
              <p className="flex items-center gap-1 text-xs text-amber-600" data-record="true">
                <KeyRound className="h-3 w-3" /> Reconnect Twitch to use this
              </p>
            )
          )}
        </div>
        {outcome && (
          <StepOutcomeMark entry={outcome} waitSeconds={isWaitingStep(node.type) ? Number(node.config.seconds) || undefined : undefined} />
        )}
        {issue && <span className="absolute -right-1 -top-1 h-3 w-3 rounded-full bg-red-500" role="img" aria-label="Needs a fix" />}
        <Handle type="source" position={Position.Bottom} className="!opacity-0" isConnectable={false} />
      </button>
      {outcome && (
        <StepOutcomeBubble
          entry={outcome}
          besideRemove={selected && !isTrigger}
          onOpen={() => openDetails(node.id)}
        />
      )}
      {waiting && <WaitingNote text={waiting} besideRemove={selected} />}
      {selected && !isTrigger && (
        <button
          type="button"
          onClick={() => removeStepWithUndo(node.id)}
          className="bg-background text-muted-foreground absolute -right-10 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full border shadow-sm transition-colors hover:border-red-500 hover:text-red-600"
          aria-label="Remove this step"
          title="Remove this step (Delete)"
        >
          <Trash2 className="h-4 w-4" />
        </button>
      )}
    </div>
  );
}
