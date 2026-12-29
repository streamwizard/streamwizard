"use client";

import { toast } from "sonner";
import { deleteCommand } from "@/actions/commands/commands";
import { deleteWorkflow } from "@/actions/workflows/manage";
import { RowMenu } from "@/components/shared/row-menu";
import { useActionTransition } from "@/hooks/use-action-transition";
import { shownName } from "@/lib/commands/describe";
import type { CommandItem } from "@/server/commands/load";

type CommandMenuProps = {
  item: { id: string | null; command: Pick<CommandItem["command"], "names" | "onTwitch" | "builtin" | "startsWorkflow" | "workflowId">; readyMade?: CommandItem["readyMade"] };
  /** Left out where the settings are on screen already. */
  onEdit?(): void;
  onDeleted?(): void;
};

/** Edit and delete, at the end of a command's row. */
export function CommandMenu({ item: { id, command, readyMade }, onEdit, onDeleted }: CommandMenuProps) {
  const [, startTransition] = useActionTransition();
  const name = shownName(command);
  const startsOver = command.builtin !== null || Boolean(readyMade);
  const onConfirm = () =>
    startTransition(async () => {
      const { error } = await (readyMade && command.workflowId ? deleteWorkflow(command.workflowId) : deleteCommand(id ?? ""));
      if (error) {
        toast.error(error);
        return;
      }
      toast.success(startsOver ? `${name} is back to how it was` : `${name} deleted`);
      onDeleted?.();
    });
  const text = `It stops working in chat. ${command.startsWorkflow ? "Your workflow stays. " : ""}You can't undo this.`;

  return (
    <RowMenu
      name={name}
      onEdit={onEdit}
      remove={
        id === null
          ? undefined
          : startsOver
            ? { label: "Start over", title: `Start over with ${name}?`, text: "It goes off, and what you changed is gone. You can't undo this.", onConfirm }
            : { label: "Delete", title: `Delete ${name}?`, text, onConfirm }
      }
    />
  );
}
