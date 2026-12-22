"use client";

import { Button, Input } from "@repo/ui";
import { useState } from "react";
import { toast } from "sonner";
import { createChannelValue } from "@/actions/values/channel";
import { createViewerValue } from "@/actions/values/viewer";
import { useActionTransition } from "@/hooks/use-action-transition";
import { BelowZeroSwitch } from "./below-zero-switch";

const KINDS = [
  { value: "number", label: "Number", like: { channel: "Deaths", viewer: "Points" } },
  { value: "text", label: "Text", like: { channel: "Current game", viewer: "Favourite game" } },
  { value: "boolean", label: "Yes/no", like: { channel: "Giveaway open", viewer: "Got a welcome" } },
] as const;

export type NewValueKind = (typeof KINDS)[number]["value"];

type NewValueFormProps = {
  id: string;
  /** One value for the whole channel, or one for each viewer. */
  scope: "channel" | "viewer";
  autoFocus?: boolean;
  /** `kind` is undefined when there already was a value with this name, which keeps its own. */
  onCreated?(key: string, kind?: NewValueKind): void;
  onCancel?(): void;
};

/**
 * Makes a saved value from just a name and what it holds. The key is made
 * from the name on the server, so nobody has to know its rules. Not a <form>:
 * it also sits inside the builder's settings.
 */
export function NewValueForm({ id, scope, autoFocus, onCreated, onCancel }: NewValueFormProps) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<NewValueKind>("number");
  const [allowNegative, setAllowNegative] = useState(false);
  const [pending, startTransition] = useActionTransition();
  const ready = name.trim() !== "" && !pending;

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
    <div className="bg-muted/40 space-y-3 rounded-lg border p-3">
      <Input
        id={id}
        value={name}
        maxLength={60}
        autoFocus={autoFocus}
        aria-label="Name"
        placeholder={`Give it a name, like ${KINDS.find((option) => option.value === kind)?.like[scope]}`}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Enter") return;
          e.preventDefault();
          if (ready) create();
        }}
      />
      {kind === "number" && <BelowZeroSwitch checked={allowNegative} onChange={setAllowNegative} />}
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex gap-1" role="group" aria-label="What it holds">
          {KINDS.map((option) => (
            <Button
              key={option.value}
              type="button"
              size="sm"
              variant={kind === option.value ? "default" : "outline"}
              aria-pressed={kind === option.value}
              onClick={() => setKind(option.value)}
            >
              {option.label}
            </Button>
          ))}
        </div>
        <div className="ml-auto flex gap-1">
          {onCancel && (
            <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
              Cancel
            </Button>
          )}
          <Button type="button" size="sm" disabled={!ready} onClick={create}>
            Make it
          </Button>
        </div>
      </div>
    </div>
  );
}
