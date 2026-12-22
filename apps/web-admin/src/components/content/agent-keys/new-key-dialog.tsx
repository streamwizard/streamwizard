"use client";

import { useId, useState } from "react";
import { Copy } from "lucide-react";
import { toast } from "sonner";
import { AGENT_KEY_DAYS, AGENT_KEY_NAME_MAX } from "@repo/cms/agent/key-rules";
import { Button, Input, NativeSelect, NativeSelectOption } from "@repo/ui";
import { createAgentKeyAction } from "@/actions/cms/agent-keys";
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@/components/shared/responsive-dialog";
import { useActionTransition } from "@/hooks/use-action-transition";
import { FormField } from "../form-field";

/** Asks what the key is for, then shows it. Closing the dialog is the last anyone sees of it. */
export function NewKeyDialog({ onClose }: { onClose: () => void }) {
  const uid = useId();
  const [name, setName] = useState("");
  const [days, setDays] = useState<number>(30);
  const [key, setKey] = useState<string | null>(null);
  const [pending, start] = useActionTransition();

  const create = () =>
    start(async () => {
      const result = await createAgentKeyAction({ name, days });
      if (result.error || !result.key) return void toast.error(result.error ?? "Couldn't make a key.");
      setKey(result.key);
    });

  const copy = (value: string) =>
    navigator.clipboard.writeText(value).then(
      () => toast.success("Key copied."),
      () => toast.error("Couldn't copy it. Select the key and copy it yourself."),
    );

  return (
    <ResponsiveDialog open onOpenChange={(open) => !open && onClose()}>
      <ResponsiveDialogContent className="sm:max-w-lg">
        <ResponsiveDialogHeader>
          <ResponsiveDialogTitle>{key ? "Copy your key" : "New key"}</ResponsiveDialogTitle>
          <ResponsiveDialogDescription>
            {key
              ? "This is the only time you see it. Lost it? Turn it off and make a new one."
              : "Your agent can read drafts, add new ones and propose changes. It can't publish or delete anything."}
          </ResponsiveDialogDescription>
        </ResponsiveDialogHeader>
        {key ? (
          <div className="flex items-center gap-2 rounded-md border bg-muted/40 p-2 text-xs">
            <code className="min-w-0 flex-1 break-all">{key}</code>
            <Button
              variant="ghost"
              size="icon"
              className="size-11 shrink-0 md:size-9"
              aria-label="Copy the key"
              onClick={() => copy(key)}
            >
              <Copy />
            </Button>
          </div>
        ) : (
          <form
            id={`${uid}-form`}
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (!pending) create();
            }}
          >
            <FormField label="Name" htmlFor={`${uid}-name`} hint="Shows up on everything the agent makes.">
              <Input
                id={`${uid}-name`}
                value={name}
                maxLength={AGENT_KEY_NAME_MAX}
                onChange={(event) => setName(event.target.value)}
                placeholder="Claude on my laptop"
              />
            </FormField>
            <FormField label="Works for" htmlFor={`${uid}-days`}>
              <NativeSelect
                id={`${uid}-days`}
                value={String(days)}
                onChange={(event) => setDays(Number(event.target.value))}
                className="w-36"
              >
                {AGENT_KEY_DAYS.map((option) => (
                  <NativeSelectOption key={option} value={String(option)}>
                    {option} days
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </FormField>
          </form>
        )}
        <ResponsiveDialogFooter>
          {key ? (
            <Button onClick={onClose}>Done</Button>
          ) : (
            <>
              <Button variant="ghost" onClick={onClose} disabled={pending}>
                Cancel
              </Button>
              <Button type="submit" form={`${uid}-form`} disabled={pending || !name.trim()}>
                {pending ? "Making it…" : "Make key"}
              </Button>
            </>
          )}
        </ResponsiveDialogFooter>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}
