"use client";

import { useState } from "react";
import { Plus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@repo/ui";
import { makeBirthdayRole } from "@/actions/discord/birthdays";
import { ListPicker, type ListPickerProps } from "@/components/discord/parts/list-picker";
import { ROLE_LIST, roleChoices } from "@/components/discord/parts/role-picker";
import { useActionTransition } from "@/hooks/use-action-transition";
import { requestOrFail } from "@/lib/actions/guard-request";

/** The role for the day. When theirs isn't there yet, one press makes it. */
export function BirthdayRole({ guildId, ...props }: ListPickerProps & { guildId: string }) {
  // Until Discord's new list is here, it would count as deleted.
  const [made, setMade] = useState<{ value: string; label: string } | null>(null);
  const [pending, startTransition] = useActionTransition();

  const make = () =>
    startTransition(async () => {
      const answer = await requestOrFail(
        () => makeBirthdayRole({ guildId }),
        (error) => ({ success: false as const, error }),
        "StreamWizard didn't answer. Look in Discord to see if the role is there before you try again.",
      );
      if (!answer.success) {
        toast.error(answer.error, { duration: 10_000 });
        return;
      }
      setMade({ value: answer.id, label: answer.name });
      props.onChange(answer.id);
      toast.success("The role is in your server. Save to use it.");
    });

  return (
    <div className="w-full min-w-0 space-y-1">
      <ListPicker
        {...ROLE_LIST}
        placeholder="No role"
        {...props}
        pick={(options) => {
          const roles = roleChoices(options);
          return made && !roles.some(({ value }) => value === made.value) ? [...roles, made] : roles;
        }}
      />
      {props.value === null && (
        <Button type="button" variant="ghost" size="sm" className="text-muted-foreground -ml-3 h-11 md:h-8" disabled={props.disabled || pending} onClick={make}>
          <Plus aria-hidden />
          {pending ? "Making it…" : "Make a birthday role"}
        </Button>
      )}
    </div>
  );
}
