"use client";

import { Switch } from "@repo/ui";
import { useRouter } from "next/navigation";
import { useOptimistic } from "react";
import { toast } from "sonner";
import { switchCommand } from "@/actions/commands/commands";
import { makeReadyMade } from "@/actions/commands/ready-made";
import { setWorkflowEnabled } from "@/actions/workflows/manage";
import { useActionTransition } from "@/hooks/use-action-transition";
import { shownName } from "@/lib/commands/describe";
import { worksAsIs } from "@/lib/commands/draft";
import { browserTimeZone } from "@/lib/workflows/time-zone";
import type { CommandItem } from "@/server/commands/load";

type CommandSwitchProps = {
  item: CommandItem;
  /** Pressed on, but it first needs an answer, or a workflow to start. */
  onIncomplete(): void;
};

/** On or off. One that starts a workflow has no switch of its own: this is the workflow's. */
export function CommandSwitch({ item: { id, command, workflow, readyMade }, onIncomplete }: CommandSwitchProps) {
  const router = useRouter();
  const [on, setOn] = useOptimistic(command.enabled);
  const [, startTransition] = useActionTransition();
  const name = shownName(command);
  const { workflowId } = command;

  const showError = (error: string, workflowId: string | undefined) => {
    const action = workflowId ? { label: "Open workflow", onClick: () => router.push(`/dashboard/workflows/${workflowId}`) } : undefined;
    toast.error(error, { duration: 10_000, action });
  };
  const switchWorkflow = async (id: string, next: boolean) => {
    const { error } = await setWorkflowEnabled(id, next);
    if (error) showError(error, id);
    else if (!readyMade) toast.success(`${name} and your workflow "${workflow?.name}" are ${next ? "on" : "off"}`);
  };
  const isIncomplete = () => (command.startsWorkflow ? !workflowId || workflow?.state === "other_trigger" : !worksAsIs(command));
  const toggle = (next: boolean) => {
    const isMade = !readyMade || id !== null;
    if (next && isMade && isIncomplete()) return onIncomplete();
    startTransition(async () => {
      setOn(next);
      if (!isMade) {
        const made = await makeReadyMade({ id: readyMade.id, enabled: true, timeZone: browserTimeZone() });
        if (made.error) showError(made.error, made.workflowId);
        return;
      }
      if (workflowId) return switchWorkflow(workflowId, next);
      const { error } = await switchCommand(id ? { id, enabled: next } : { builtin: command.builtin ?? "", enabled: true });
      if (error) showError(error, undefined);
    });
  };

  return (
    <>
      <span className="text-muted-foreground hidden w-7 text-right text-sm sm:block" aria-hidden>
        {on ? "On" : "Off"}
      </span>
      <Switch checked={on} onCheckedChange={toggle} aria-label={`${name}, on or off`} className="relative mr-2 after:absolute after:-inset-x-1.5 after:-inset-y-3.5" />
    </>
  );
}
