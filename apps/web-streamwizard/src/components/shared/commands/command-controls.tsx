"use client";

import { Switch } from "@repo/ui";
import { useOptimistic } from "react";
import { toast } from "sonner";
import { deleteCommand, switchCommand } from "@/actions/commands/commands";
import { RowMenu } from "@/components/shared/row-menu";
import { useActionTransition } from "@/hooks/use-action-transition";
import { worksAsIs } from "@/lib/commands/draft";
import type { CommandItem } from "@/server/commands/load";

type CommandControlsProps = {
  item: Pick<CommandItem, "id" | "command" | "workflow">;
  /** `turnOn`: the switch was pressed, but it first needs an answer. */
  onEdit(turnOn: boolean): void;
};

/** On or off, edit and delete, at the end of a command's row. */
export function CommandControls({ item: { id, command, workflow }, onEdit }: CommandControlsProps) {
  const [on, setOn] = useOptimistic(command.enabled);
  const [, startTransition] = useActionTransition();
  const name = `!${command.names[0]}`;

  const toggle = (next: boolean) => {
    if (next && (!worksAsIs(command) || (command.startsWorkflow && workflow?.state === "other_trigger"))) return onEdit(true);
    startTransition(async () => {
      setOn(next);
      const input = id ? { id, enabled: next } : { builtin: command.builtin ?? "", enabled: true as const };
      const { error } = await switchCommand(input);
      if (error) toast.error(error, { duration: 10_000 });
    });
  };
  const remove = () =>
    startTransition(async () => {
      const { error } = await deleteCommand(id ?? "");
      if (error) toast.error(error);
      else toast.success(command.builtin ? `${name} is back to how it was` : `${name} deleted`);
    });

  return (
    <>
      <span className="text-muted-foreground hidden w-7 text-right text-sm sm:block" aria-hidden>
        {on ? "On" : "Off"}
      </span>
      <Switch checked={on} onCheckedChange={toggle} aria-label={`${name}, on or off`} className="relative mr-2 after:absolute after:-inset-x-1.5 after:-inset-y-3.5" />
      <RowMenu
        name={name}
        onEdit={() => onEdit(false)}
        remove={
          id === null
            ? undefined
            : command.builtin
              ? { label: "Start over", title: `Start over with ${name}?`, text: "It goes off, and what you changed is gone. You can't undo this.", onConfirm: remove }
              : { label: "Delete", title: `Delete ${name}?`, text: "It stops working in chat. You can't undo this.", onConfirm: remove }
        }
      />
    </>
  );
}
