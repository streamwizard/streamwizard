"use client";

import { Button, Card, NativeSelect, NativeSelectOption } from "@repo/ui";
import { valueName } from "@repo/workflows/catalog/state";
import type { ValueKind } from "@repo/workflows/definition/saved-values";
import { ChevronDown, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { deleteViewerKey, setViewerAllowNegative, setViewerReset } from "@/actions/values/viewer";
import { BelowZeroSwitch } from "@/components/shared/values/below-zero-switch";
import { NewValueForm } from "@/components/shared/values/new-value-form";
import { useActionTransition } from "@/hooks/use-action-transition";
import { ViewerList } from "./viewer-list";

export type ViewerKeyItem = { key: string; label: string; kind: ValueKind; allowNegative: boolean; resetPolicy: "never" | "stream" };

const MAX_VIEWER_KEYS = 20;

function KeyRow({ item }: { item: ViewerKeyItem }) {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useActionTransition();
  const name = item.label || valueName(item.key);
  const run = (action: () => Promise<{ error: string | null }>) =>
    startTransition(async () => {
      const { error } = await action();
      if (error) toast.error(error);
    });

  return (
    <div className="py-2">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="flex min-w-40 flex-1 items-center gap-2 text-left" aria-expanded={open} onClick={() => setOpen(!open)}>
          <ChevronDown className={`h-4 w-4 shrink-0 transition-transform ${open ? "" : "-rotate-90"}`} />
          <span className="truncate text-sm font-medium">{name}</span>
        </button>
        {item.kind === "number" && (
          <BelowZeroSwitch
            name={name}
            checked={item.allowNegative}
            disabled={pending}
            onChange={(allowNegative) =>
              (allowNegative || window.confirm(`Stop ${name} at 0? Every viewer below 0 goes to 0, and you can't undo that.`)) &&
              run(() => setViewerAllowNegative({ key: item.key, allowNegative }))
            }
          />
        )}
        <NativeSelect
          className="w-48"
          value={item.resetPolicy}
          disabled={pending}
          aria-label={`When ${name} starts over`}
          onChange={(e) => run(() => setViewerReset({ key: item.key, resetPolicy: e.target.value }))}
        >
          <NativeSelectOption value="never">Keeps going</NativeSelectOption>
          <NativeSelectOption value="stream">Starts over each stream</NativeSelectOption>
        </NativeSelect>
        <Button
          variant="ghost"
          size="icon"
          disabled={pending}
          aria-label={`Delete ${name}`}
          onClick={() => window.confirm(`Delete ${name}? Every viewer loses theirs.`) && run(() => deleteViewerKey(item.key))}
        >
          <Trash2 className="h-4 w-4" />
        </Button>
      </div>
      {open && <ViewerList key={String(item.allowNegative)} valueKey={item.key} kind={item.kind} />}
    </div>
  );
}

/** The values every viewer has their own of, each with its viewers, and a form for a new one. */
export function ViewerValues({ items }: { items: ViewerKeyItem[] }) {
  return (
    <Card className="space-y-3 p-4">
      {items.length > 0 && (
        <div className="divide-y">
          {items.map((item) => (
            <KeyRow key={item.key} item={item} />
          ))}
        </div>
      )}
      {items.length >= MAX_VIEWER_KEYS ? (
        <p className="text-muted-foreground text-sm">You have {MAX_VIEWER_KEYS}, the most you can have. Delete one to make another.</p>
      ) : (
        <NewValueForm id="new-viewer-value" scope="viewer" />
      )}
    </Card>
  );
}
