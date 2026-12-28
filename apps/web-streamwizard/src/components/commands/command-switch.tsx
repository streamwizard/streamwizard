"use client";

import { Switch } from "@repo/ui";
import { useRouter } from "next/navigation";
import { useOptimistic } from "react";
import { toast } from "sonner";
import { switchCommand } from "@/actions/commands/commands";
import { setWorkflowEnabled } from "@/actions/workflows/manage";
import { useActionTransition } from "@/hooks/use-action-transition";
import { worksAsIs } from "@/lib/commands/draft";
import type { CommandItem } from "@/server/commands/load";

type CommandSwitchProps = {
  item: CommandItem;
  /** Pressed on, but it first needs an answer, or a workflow to start. */
  onIncomplete(): void;
};

/** On or off. One that starts a workflow has no switch of its own: this is the workflow's. */
export function CommandSwitch({ item: { id, command, workflow }, onIncomplete }: CommandSwitchProps) {
  const router = useRouter();
  const [on, setOn] = useOptimistic(command.enabled);
  const [, startTransition] = useActionTransition();
  const name = `!${command.names[0]}`;
  const { workflowId } = command;

  const switchWorkflow = async (id: string, next: boolean) => {
    const { error } = await setWorkflowEnabled(id, next);
    if (!error) toast.success(`${name} and your workflow "${workflow?.name}" are ${next ? "on" : "off"}`);
    else toast.error(error, { duration: 10_000, action: { label: "Open workflow", onClick: () => router.push(`/dashboard/workflows/${id}`) } });
  };
  const toggle = (next: boolean) => {
    if (next && (command.startsWorkflow ? !workflowId || workflow?.state === "other_trigger" : !worksAsIs(command))) return onIncomplete();
    startTransition(async () => {
      setOn(next);
      if (workflowId) return switchWorkflow(workflowId, next);
      const { error } = await switchCommand(id ? { id, enabled: next } : { builtin: command.builtin ?? "", enabled: true });
      if (error) toast.error(error, { duration: 10_000 });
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
