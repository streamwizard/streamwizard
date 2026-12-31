"use client";

import { Button } from "@repo/ui";
import type { CommandWorkflow } from "@repo/supabase/queries/commands/chat-commands";
import Link from "next/link";
import { useOptimistic } from "react";
import { toast } from "sonner";
import { setWorkflowEnabled } from "@/actions/workflows/manage";
import { OnOffSwitch } from "@/components/shared/on-off-switch";
import { RowMenu } from "@/components/shared/row-menu";
import { useActionTransition } from "@/hooks/use-action-transition";
import { platformsText } from "@/lib/commands/describe";
import type { WorkflowCommand } from "@/server/commands/names";
import { CommandTableRow } from "./commands-table-row";

export const workflowPath = (id: string) => `/dashboard/workflows/${id}`;

export function WorkflowLink({ id, name }: { id: string; name: string }) {
  return (
    <Link href={workflowPath(id)} className="underline underline-offset-4">
      {name}
    </Link>
  );
}

/** A workflow with the command in its own trigger. Everything about it is in the workflow editor. */
export function WorkflowRow({ name, workflow, hasDiscord }: { name: string; workflow: WorkflowCommand; hasDiscord: boolean }) {
  const { workflowId, workflowName, platform, enabled } = workflow;
  const [on, setOn] = useOptimistic(enabled);
  const [, startTransition] = useActionTransition();
  const toggle = (next: boolean) =>
    startTransition(async () => {
      setOn(next);
      const { error } = await setWorkflowEnabled(workflowId, next);
      if (error) toast.error(error, { duration: 10_000 });
    });
  return (
    <CommandTableRow
      name={name}
      type="Workflow"
      text={
        <>
          Starts <WorkflowLink id={workflowId} name={workflowName} />
        </>
      }
      platforms={hasDiscord ? platformsText(platform === "twitch", platform === "discord") : null}
      status={<OnOffSwitch name={name} on={on} onToggle={toggle} />}
      menu={<RowMenu name={name} workflowHref={workflowPath(workflowId)} />}
      open={workflowPath(workflowId)}
    />
  );
}

/** A workflow that waits for a command, and has none yet. */
export function UnnamedRow({ name, workflow, hasDiscord, onName }: { name: string; workflow: CommandWorkflow; hasDiscord: boolean; onName(): void }) {
  return (
    <CommandTableRow
      name={name}
      type="Workflow"
      text={
        <>
          Your workflow <WorkflowLink id={workflow.id} name={workflow.name} /> starts with a command. Pick what people type.
        </>
      }
      platforms={hasDiscord ? "" : null}
      status={
        <Button variant="outline" size="sm" className="h-11 md:h-8" aria-label={`Add a command for ${workflow.name}`} onClick={onName}>
          Add
        </Button>
      }
      menu={<RowMenu name={workflow.name} workflowHref={workflowPath(workflow.id)} />}
      open={onName}
    />
  );
}
