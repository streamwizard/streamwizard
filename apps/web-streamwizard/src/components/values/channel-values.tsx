"use client";

import { Button, Card, Input, NativeSelect, NativeSelectOption } from "@repo/ui";
import { valueName } from "@repo/workflows/catalog/state";
import type { ValueKind } from "@repo/workflows/definition/saved-values";
import { Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { deleteChannelValue, setChannelAllowNegative, setChannelReset, setChannelValue } from "@/actions/values/channel";
import { BelowZeroSwitch } from "@/components/shared/values/below-zero-switch";
import { NewValueForm } from "@/components/shared/values/new-value-form";
import { useActionTransition } from "@/hooks/use-action-transition";
import { requestOrFail } from "@/lib/actions/guard-request";
import { YesNoSelect } from "./yes-no-select";

export type ChannelValueItem = {
  key: string;
  value: string;
  kind: ValueKind;
  allowNegative: boolean;
  resetPolicy: "never" | "stream" | "daily";
};

const RESETS = [
  { value: "never", label: "Keeps going" },
  { value: "stream", label: "Starts over each stream" },
  { value: "daily", label: "Starts over each day" },
] as const;

function ValueRow({ item }: { item: ChannelValueItem }) {
  const name = valueName(item.key);
  const [value, setValue] = useState(item.value);
  const [pending, startTransition] = useActionTransition();
  const run = (action: () => Promise<{ error: string | null }>) =>
    startTransition(async () => {
      const { error } = await action();
      if (error) toast.error(error);
    });
  // Apart from the rest: leaving the box by clicking the switch must not turn that switch off under the click.
  const [saving, startSaving] = useActionTransition();
  const save = (next: string) =>
    startSaving(async () => {
      const { error } = await requestOrFail(() => setChannelValue({ key: item.key, value: next }), (message) => ({ error: message }));
      if (!error) return;
      toast.error(error);
      setValue(item.value);
    });
  const setAllowNegative = (allowNegative: boolean) => {
    if (!allowNegative && Number(item.value) < 0 && !window.confirm(`${name} is ${item.value} now. It goes to 0. Go on?`)) return;
    run(() => setChannelAllowNegative({ key: item.key, allowNegative }));
  };

  return (
    <div className="flex flex-wrap items-center gap-2 py-2">
      <span className="w-40 shrink-0 truncate text-sm font-medium" title={`In a custom widget: ${item.key}`}>
        {name}
      </span>
      {item.kind === "boolean" ? (
        <YesNoSelect
          label={`Value of ${name}`}
          value={value}
          disabled={pending || saving}
          onChange={(next) => {
            setValue(next);
            save(next);
          }}
        />
      ) : (
        <Input
          className="min-w-32 flex-1"
          value={value}
          disabled={pending || saving}
          aria-label={`Value of ${name}`}
          onChange={(e) => setValue(e.target.value)}
          onBlur={() => value !== item.value && save(value)}
        />
      )}
      {item.kind === "number" && (
        <BelowZeroSwitch
          name={name}
          checked={item.allowNegative}
          disabled={pending}
          onChange={setAllowNegative}
        />
      )}
      <NativeSelect
        className="w-48"
        value={item.resetPolicy}
        disabled={pending}
        aria-label={`When ${name} starts over`}
        onChange={(e) => run(() => setChannelReset({ key: item.key, resetPolicy: e.target.value }))}
      >
        {RESETS.map((r) => (
          <NativeSelectOption key={r.value} value={r.value}>
            {r.label}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      <Button variant="ghost" size="icon" disabled={pending} aria-label={`Delete ${name}`} onClick={() => window.confirm(`Delete ${name}?`) && run(() => deleteChannelValue(item.key))}>
        <Trash2 className="h-4 w-4" />
      </Button>
    </div>
  );
}

/** The channel's saved values: change one, pick when it starts over, delete it, or make one. */
export function ChannelValues({ items }: { items: ChannelValueItem[] }) {
  return (
    <Card className="space-y-3 p-4">
      {items.length > 0 && (
        <div className="divide-y">
          {items.map((item) => (
            <ValueRow key={`${item.key}:${item.value}`} item={item} />
          ))}
        </div>
      )}
      <NewValueForm id="new-channel-value" scope="channel" />
    </Card>
  );
}
