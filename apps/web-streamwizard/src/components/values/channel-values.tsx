"use client";

import { Button, Card, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, IconButton, Input, Label, Switch } from "@repo/ui";
import { valueName } from "@repo/workflows/catalog/state";
import type { ValueKind } from "@repo/workflows/definition/saved-values";
import { Minus, Plus } from "lucide-react";
import { type FormEvent, useId, useOptimistic, useState } from "react";
import { toast } from "sonner";
import { changeChannelValue, deleteChannelValue, stepChannelValue } from "@/actions/values/channel";
import { BelowZeroSwitch } from "@/components/shared/values/below-zero-switch";
import { useActionTransition } from "@/hooks/use-action-transition";
import type { UsedIn } from "@/lib/values/used-in";
import { type ResetPolicy, ResetSelect } from "./reset-select";
import { ValueRow } from "./value-row";
import { YesNoSelect } from "./yes-no-select";

export type ChannelValueItem = {
  key: string;
  /** As text; "true" or "false" for a yes or no. */
  value: string;
  kind: ValueKind;
  /** A widget saved it in a format of its own. */
  byWidget: boolean;
  allowNegative: boolean;
  resetPolicy: ResetPolicy;
  usedIn: UsedIn;
};

const RESETS = ["never", "stream", "daily"] as const;

/** - 12 +. Shows the new number at once; every press is its own step, so pressing fast counts them all. */
function Stepper({ item, name }: { item: ChannelValueItem; name: string }) {
  const [count, step] = useOptimistic(Number(item.value), (now, by: 1 | -1) => (item.allowNegative ? now + by : Math.max(0, now + by)));
  const [, startTransition] = useActionTransition();
  const press = (by: 1 | -1) =>
    startTransition(async () => {
      step(by);
      const { error } = await stepChannelValue({ key: item.key, by });
      if (error) toast.error(error);
    });

  return (
    <div className="flex items-center gap-1">
      <IconButton label={`Take 1 off ${name}`} variant="outline" disabled={!item.allowNegative && count <= 0} onClick={() => press(-1)}>
        <Minus />
      </IconButton>
      <output className="min-w-14 px-1 text-center text-lg font-semibold tabular-nums" aria-label={`${name} is now`}>
        {count}
      </output>
      <IconButton label={`Add 1 to ${name}`} variant="outline" onClick={() => press(1)}>
        <Plus />
      </IconButton>
    </div>
  );
}

function YesNoSwitch({ item, name }: { item: ChannelValueItem; name: string }) {
  const [on, setOn] = useOptimistic(item.value === "true");
  const [, startTransition] = useActionTransition();
  const toggle = (next: boolean) =>
    startTransition(async () => {
      setOn(next);
      const { error } = await changeChannelValue({ key: item.key, value: String(next) });
      if (error) toast.error(error);
    });

  return (
    <div className="flex items-center gap-2">
      <span className="text-muted-foreground w-7 text-right text-sm" aria-hidden>
        {on ? "Yes" : "No"}
      </span>
      <Switch checked={on} onCheckedChange={toggle} aria-label={`${name}, yes or no`} className="relative after:absolute after:-inset-x-1.5 after:-inset-y-3.5" />
    </div>
  );
}

function CurrentValue({ item, name, onEdit }: { item: ChannelValueItem; name: string; onEdit(): void }) {
  if (item.kind === "number") return <Stepper item={item} name={name} />;
  if (item.kind === "boolean") return <YesNoSwitch item={item} name={name} />;
  return (
    <Button variant="outline" size="sm" className="h-11 max-w-56 min-w-0 md:h-8" aria-label={`Change ${name}`} onClick={onEdit}>
      <span className="truncate">{item.value || "Empty"}</span>
    </Button>
  );
}

function EditForm({ item, onDone }: { item: ChannelValueItem; onDone(): void }) {
  const id = useId();
  const [value, setValue] = useState(item.value);
  const [resetPolicy, setResetPolicy] = useState(item.resetPolicy);
  const [allowNegative, setAllowNegative] = useState(item.allowNegative);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useActionTransition();
  const goesToZero = item.kind === "number" && !allowNegative && value === item.value && Number(item.value) < 0;

  const save = (event: FormEvent) => {
    event.preventDefault();
    startTransition(async () => {
      const result = await changeChannelValue({
        key: item.key,
        // Only when it was changed here: a workflow may have counted on while this was open.
        value: value === item.value ? undefined : value,
        resetPolicy,
        allowNegative: item.kind === "number" ? allowNegative : undefined,
      });
      if (result.error) setError(result.error);
      else onDone();
    });
  };

  return (
    <form onSubmit={save} className="space-y-4">
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-value`}>What is it now?</Label>
        {item.kind === "boolean" ? (
          <YesNoSelect id={`${id}-value`} value={value} onChange={setValue} />
        ) : (
          <Input
            id={`${id}-value`}
            className="h-11 md:h-9"
            value={value}
            inputMode={item.kind === "number" ? "decimal" : undefined}
            autoComplete="off"
            aria-invalid={error !== null}
            aria-describedby={error ? `${id}-error` : undefined}
            onChange={(e) => {
              setValue(e.target.value);
              setError(null);
            }}
          />
        )}
        {error && (
          <p id={`${id}-error`} role="alert" className="text-destructive text-sm">
            {error}
          </p>
        )}
        {item.byWidget && <p className="text-muted-foreground text-sm">A widget keeps this in its own format. Only change what&apos;s inside the brackets.</p>}
      </div>
      <ResetSelect id={`${id}-reset`} value={resetPolicy} choices={RESETS} onChange={setResetPolicy} />
      {item.kind === "number" && <BelowZeroSwitch id={`${id}-below-zero`} checked={allowNegative} onChange={setAllowNegative} />}
      {goesToZero && <p className="text-sm">It is {item.value} now, so saving puts it at 0.</p>}
      <p className="text-muted-foreground text-xs">
        Making your own widget? There it&apos;s called <code>{item.key}</code>.
      </p>
      <DialogFooter>
        <Button type="button" variant="ghost" className="h-11 md:h-9" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" className="h-11 md:h-9" disabled={pending}>
          {pending ? "Saving…" : "Save"}
        </Button>
      </DialogFooter>
    </form>
  );
}

function ChannelRow({ item }: { item: ChannelValueItem }) {
  const [editing, setEditing] = useState(false);
  const [, startTransition] = useActionTransition();
  const name = valueName(item.key);
  const remove = () =>
    startTransition(async () => {
      const { error } = await deleteChannelValue(item.key);
      if (error) toast.error(error);
      else toast.success(`${name} deleted`);
    });

  return (
    <ValueRow
      name={name}
      resetPolicy={item.resetPolicy}
      usedIn={item.usedIn}
      deleteText={item.usedIn.length > 0 ? `What it holds now is gone. ${item.usedIn[0]?.name} still uses it, and starts it again from nothing.` : "What it holds now is gone."}
      onEdit={() => setEditing(true)}
      onDelete={remove}
      control={<CurrentValue item={item} name={name} onEdit={() => setEditing(true)} />}
    >
      <Dialog open={editing} onOpenChange={setEditing}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="pr-6 leading-snug [overflow-wrap:anywhere]">{name}</DialogTitle>
            <DialogDescription>One for your whole channel.</DialogDescription>
          </DialogHeader>
          <EditForm item={item} onDone={() => setEditing(false)} />
        </DialogContent>
      </Dialog>
    </ValueRow>
  );
}

/** The channel's saved values: step one up or down, switch it, or open it to change the rest. */
export function ChannelValues({ items }: { items: ChannelValueItem[] }) {
  return (
    <Card className="gap-0 overflow-hidden py-0">
      <ul className="divide-y">
        {items.map((item) => (
          <ChannelRow key={item.key} item={item} />
        ))}
      </ul>
    </Card>
  );
}
