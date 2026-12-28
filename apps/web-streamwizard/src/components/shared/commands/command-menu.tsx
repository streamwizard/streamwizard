"use client";

import { toast } from "sonner";
import { deleteCommand } from "@/actions/commands/commands";
import { RowMenu } from "@/components/shared/row-menu";
import { useActionTransition } from "@/hooks/use-action-transition";
import type { CommandItem } from "@/server/commands/load";

type CommandMenuProps = {
  item: Pick<CommandItem, "id" | "command">;
  onEdit(): void;
};

/** Edit and delete, at the end of a command's row. */
export function CommandMenu({ item: { id, command }, onEdit }: CommandMenuProps) {
  const [, startTransition] = useActionTransition();
  const name = `!${command.names[0]}`;
  const onConfirm = () =>
    startTransition(async () => {
      const { error } = await deleteCommand(id ?? "");
      if (error) toast.error(error);
      else toast.success(command.builtin ? `${name} is back to how it was` : `${name} deleted`);
    });
  const text = `It stops working in chat. ${command.startsWorkflow ? "Your workflow stays. " : ""}You can't undo this.`;

  return (
    <RowMenu
      name={name}
      onEdit={onEdit}
      remove={
        id === null
          ? undefined
          : command.builtin
            ? { label: "Start over", title: `Start over with ${name}?`, text: "It goes off, and what you changed is gone. You can't undo this.", onConfirm }
            : { label: "Delete", title: `Delete ${name}?`, text, onConfirm }
      }
    />
  );
}
