"use client";

import { Button, Input, Label, ToggleGroup, ToggleGroupItem } from "@repo/ui";
import { useState } from "react";
import { toast } from "sonner";
import { createChannelValue } from "@/actions/values/channel";
import { createViewerValue } from "@/actions/values/viewer";
import { useActionTransition } from "@/hooks/use-action-transition";
import { BelowZeroSwitch } from "./below-zero-switch";

const KINDS = [
  { value: "number", label: "Number", help: "Counts up and down.", like: { channel: "Deaths", viewer: "Points" } },
  { value: "text", label: "Text", help: "A word or a sentence.", like: { channel: "Current game", viewer: "Favorite game" } },
  { value: "boolean", label: "Yes or no", help: "Something that is on or off.", like: { channel: "Giveaway open", viewer: "Got a welcome" } },
] as const;

export type NewValueKind = (typeof KINDS)[number]["value"];

type NewValueFormProps = {
  id: string;
  /** One value for the whole channel, or one for each viewer. */
  scope: "channel" | "viewer";
  autoFocus?: boolean;
  /** For something that counts: a text or a yes or no doesn't fit there. */
  onlyNumbers?: boolean;
  /** `kind` is undefined when there already was a value with this name, which keeps its own. */
  onCreated?(key: string, kind?: NewValueKind): void;
  onCancel?(): void;
};

/**
 * Makes a saved value from just a name and what it holds. The key is made
 * from the name on the server, so nobody has to know its rules. Not a <form>:
 * it also sits inside the builder's settings.
 */
export function NewValueForm({ id, scope, autoFocus, onlyNumbers = false, onCreated, onCancel }: NewValueFormProps) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<NewValueKind>("number");
  const [allowNegative, setAllowNegative] = useState(false);
  const [pending, startTransition] = useActionTransition();
  const ready = name.trim() !== "" && !pending;
  const chosen = KINDS.find((option) => option.value === kind) ?? KINDS[0];

  const create = () =>
    startTransition(async () => {
      const { key, existed, error } = await (scope === "channel" ? createChannelValue : createViewerValue)({ name, kind, allowNegative });
      if (!key) {
        toast.error(error ?? "Couldn't make that value. Try again in a minute.");
        return;
      }
      if (existed) toast.info(`You already have ${name.trim()}. It stays as it was.`);
      setName("");
      setAllowNegative(false);
      onCreated?.(key, existed ? undefined : kind);
    });

  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <Label htmlFor={id}>Name</Label>
        <Input
          id={id}
          className="h-11 md:h-9"
          value={name}
          maxLength={60}
          autoFocus={autoFocus}
          autoComplete="off"
          placeholder={`Like ${chosen.like[scope]}`}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            e.preventDefault();
            if (ready) create();
          }}
        />
      </div>
      {!onlyNumbers && (
        <div className="space-y-1.5">
          <Label id={`${id}-kind`}>What does it hold?</Label>
          <ToggleGroup
            type="single"
            variant="outline"
            className="w-full"
            aria-labelledby={`${id}-kind`}
            value={kind}
            // Pressing the chosen one again gives "", and one is always chosen.
            onValueChange={(next) => next && setKind(next as NewValueKind)}
          >
            {KINDS.map((option) => (
              <ToggleGroupItem key={option.value} value={option.value} className="h-11 flex-1 md:h-9">
                {option.label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          <p className="text-muted-foreground text-sm">{chosen.help}</p>
        </div>
      )}
      {kind === "number" && <BelowZeroSwitch id={`${id}-below-zero`} checked={allowNegative} onChange={setAllowNegative} />}
      <div className="flex justify-end gap-2">
        {onCancel && (
          <Button type="button" variant="ghost" className="h-11 md:h-9" onClick={onCancel}>
            Cancel
          </Button>
        )}
        <Button type="button" className="h-11 md:h-9" disabled={!ready} onClick={create}>
          {pending ? "Making it…" : "Make value"}
        </Button>
      </div>
    </div>
  );
}
