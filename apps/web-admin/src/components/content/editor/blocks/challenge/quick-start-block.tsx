"use client";

import { useId } from "react";
import type { ReactNodeViewProps } from "@tiptap/react";
import { ListOrdered, RotateCcw } from "lucide-react";
import {
  MAX_QUICK_START_STEPS,
  MAX_STEP_BODY_LENGTH,
  MAX_STEP_TITLE_LENGTH,
  defaultQuickStartSteps,
  type ChallengeStep,
} from "@repo/cms";
import { EMPTY_STEP, draftSteps, movedRow, patchedRow, withRow, withoutRow } from "@/lib/cms/challenge-rows";
import { EditButton } from "@/components/content/editor/lockable";
import { ConfirmButton } from "@/components/content/confirm-button";
import { ChallengeBlockCard, useDownloadAttrs } from "./challenge-block-card";
import { LOADER_NAMES } from "./download-block";
import { DraftInput, DraftTextarea } from "./draft-field";
import { InlinePreview } from "./inline-preview";
import { AddRowButton, RowControls, focusRow } from "./row-controls";

// The install steps, written in the block. Each step is a title and a line
// of text in the inline syntax; {version} is the download block's Minecraft
// version. A block left without steps shows the defaults on the page.

function StepRow({
  steps,
  index,
  vars,
  onChange,
}: {
  steps: ChallengeStep[];
  index: number;
  vars: Record<string, string>;
  onChange: (steps: ChallengeStep[]) => void;
}) {
  const uid = useId();
  const step = steps[index]!;
  const n = index + 1;
  return (
    <li data-row={index} className="flex gap-3 px-3 py-3">
      <span className="mt-1.5 w-5 shrink-0 text-right font-mono text-xs tabular-nums text-muted-foreground" aria-hidden>
        {n}.
      </span>
      <div className="min-w-0 flex-1 space-y-2">
        <DraftInput
          data-field="title"
          value={step.title}
          onValueChange={(title) => onChange(patchedRow(steps, index, { title }))}
          maxLength={MAX_STEP_TITLE_LENGTH}
          placeholder="Download the jar"
          aria-label={`Title of step ${n}`}
          className="font-medium"
        />
        <DraftTextarea
          value={step.body}
          onValueChange={(body) => onChange(patchedRow(steps, index, { body }))}
          maxLength={MAX_STEP_BODY_LENGTH}
          placeholder="What to do, in a sentence or two."
          aria-label={`Text of step ${n}`}
          aria-describedby={step.title || step.body ? `${uid}-preview` : undefined}
        />
        {(step.title || step.body) && (
          <div id={`${uid}-preview`} className="rounded-md border border-dashed px-3 py-2 text-xs">
            <span className="sr-only">Preview: </span>
            {step.title && (
              <p className="font-medium text-foreground">
                <InlinePreview text={step.title} vars={vars} />
              </p>
            )}
            {step.body && (
              <p className="text-muted-foreground">
                <InlinePreview text={step.body} vars={vars} />
              </p>
            )}
          </div>
        )}
      </div>
      <RowControls
        name={`step ${n}`}
        canMoveUp={index > 0}
        canMoveDown={index < steps.length - 1}
        onMove={(delta) => {
          onChange(movedRow(steps, index, delta));
          return index + delta;
        }}
        onRemove={() => onChange(withoutRow(steps, index))}
      />
    </li>
  );
}

export function QuickStartBlockView({ editor, node, updateAttributes, deleteNode, selected }: ReactNodeViewProps) {
  const download = useDownloadAttrs(editor);
  const loader = download?.loader ?? "paper";
  const vars = { version: download?.minecraftVersion || "the right version" };
  const steps = draftSteps(node.attrs);
  const change = (next: ChallengeStep[]) => updateAttributes({ steps: next });

  return (
    <ChallengeBlockCard
      icon={ListOrdered}
      title="Quick start"
      caption={`How to install and start it. Up to ${MAX_QUICK_START_STEPS} steps, side by side on the page.`}
      selected={selected}
      onRemove={deleteNode}
    >
      <div data-row-list className="space-y-3">
        {steps.length > 0 ? (
          <ol className="divide-y rounded-md border bg-background">
            {steps.map((_, index) => (
              <StepRow key={index} steps={steps} index={index} vars={vars} onChange={change} />
            ))}
          </ol>
        ) : (
          <p className="rounded-md border border-dashed px-4 py-3 text-center text-muted-foreground">
            No steps yet, so the page shows the default steps for a {LOADER_NAMES[loader]}.
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <AddRowButton
            label="Add step"
            disabled={steps.length >= MAX_QUICK_START_STEPS}
            disabledHint={`Up to ${MAX_QUICK_START_STEPS} steps.`}
            onAdd={(button) => {
              change(withRow(steps, EMPTY_STEP, MAX_QUICK_START_STEPS));
              focusRow(button, steps.length, ['[data-field="title"]']);
            }}
          />
          <ConfirmButton
            title="Reset to the default steps?"
            description={`Replaces these steps with the default ones for a ${LOADER_NAMES[loader]}.`}
            confirmLabel="Reset"
            cancelLabel="Keep mine"
            onConfirm={() => updateAttributes({ steps: defaultQuickStartSteps(loader) })}
          >
            <EditButton type="button" size="sm" variant="ghost" className="text-muted-foreground">
              <RotateCcw aria-hidden />
              Reset to default
            </EditButton>
          </ConfirmButton>
        </div>
        <p className="text-xs text-muted-foreground">
          Use <code className="font-mono">`code`</code>, <code className="font-mono">[text](link)</code> and{" "}
          <code className="font-mono">{"{version}"}</code>. {"{version}"} is the Minecraft version from the Download
          block.
        </p>
      </div>
    </ChallengeBlockCard>
  );
}
