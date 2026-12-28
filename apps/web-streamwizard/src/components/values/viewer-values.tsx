"use client";

import { Button, Card, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@repo/ui";
import { valueName } from "@repo/workflows/catalog/state";
import type { ValueKind } from "@repo/workflows/definition/saved-values";
import { ChevronDown } from "lucide-react";
import { type FormEvent, useId, useState } from "react";
import { toast } from "sonner";
import { changeViewerSettings, deleteViewerKey } from "@/actions/values/viewer";
import { BelowZeroSwitch } from "@/components/shared/values/below-zero-switch";
import { useActionTransition } from "@/hooks/use-action-transition";
import { cn } from "@/lib/utils";
import type { UsedIn } from "@/lib/values/used-in";
import { ResetSelect } from "./reset-select";
import { ValueRow } from "./value-row";
import { ViewerList } from "./viewer-list";

export type ViewerKeyItem = {
  key: string;
  label: string;
  kind: ValueKind;
  allowNegative: boolean;
  resetPolicy: "never" | "stream";
  usedIn: UsedIn;
};

const RESETS = ["never", "stream"] as const;

function SettingsForm({ item, onDone }: { item: ViewerKeyItem; onDone(): void }) {
  const id = useId();
  const [resetPolicy, setResetPolicy] = useState<"never" | "stream">(item.resetPolicy);
  const [allowNegative, setAllowNegative] = useState(item.allowNegative);
  const [pending, startTransition] = useActionTransition();
  const save = (event: FormEvent) => {
    event.preventDefault();
    startTransition(async () => {
      const { error } = await changeViewerSettings({ key: item.key, resetPolicy, allowNegative });
      if (error) toast.error(error);
      else onDone();
    });
  };

  return (
    <form onSubmit={save} className="space-y-4">
      <ResetSelect<"never" | "stream"> id={`${id}-reset`} value={resetPolicy} choices={RESETS} onChange={setResetPolicy} />
      {resetPolicy === "stream" && item.resetPolicy !== "stream" && <p className="text-sm">Every viewer loses what they have when your next stream starts.</p>}
      {item.kind === "number" && <BelowZeroSwitch id={`${id}-below-zero`} checked={allowNegative} onChange={setAllowNegative} />}
      {item.allowNegative && !allowNegative && <p className="text-sm">Saving puts every viewer who is below 0 at 0. You can&apos;t undo that.</p>}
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

function KeyRow({ item }: { item: ViewerKeyItem }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [, startTransition] = useActionTransition();
  const name = item.label || valueName(item.key);
  const remove = () =>
    startTransition(async () => {
      const { error } = await deleteViewerKey(item.key);
      if (error) toast.error(error);
      else toast.success(`${name} deleted`);
    });

  return (
    <ValueRow
      name={name}
      resetPolicy={item.resetPolicy}
      usedIn={item.usedIn}
      deleteText={`Every viewer loses theirs.${item.usedIn.length > 0 ? ` ${item.usedIn[0]?.name} uses it and stops working.` : ""}`}
      onEdit={() => setEditing(true)}
      onDelete={remove}
      control={
        <Button variant="outline" size="sm" className="h-11 md:h-8" aria-expanded={open} aria-controls={id} aria-label={`Viewers with ${name}`} onClick={() => setOpen(!open)}>
          Viewers
          <ChevronDown className={cn("transition-transform", open && "rotate-180")} aria-hidden />
        </Button>
      }
    >
      <div id={id}>{open && <ViewerList key={String(item.allowNegative)} valueKey={item.key} name={name} kind={item.kind} />}</div>
      <Dialog open={editing} onOpenChange={setEditing}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="pr-6 leading-snug [overflow-wrap:anywhere]">{name}</DialogTitle>
            <DialogDescription>Every viewer has their own.</DialogDescription>
          </DialogHeader>
          <SettingsForm item={item} onDone={() => setEditing(false)} />
        </DialogContent>
      </Dialog>
    </ValueRow>
  );
}

/** The values every viewer has their own of, each with its viewers. */
export function ViewerValues({ items }: { items: ViewerKeyItem[] }) {
  return (
    <Card className="gap-0 overflow-hidden py-0">
      <ul className="divide-y">
        {items.map((item) => (
          <KeyRow key={item.key} item={item} />
        ))}
      </ul>
    </Card>
  );
}
