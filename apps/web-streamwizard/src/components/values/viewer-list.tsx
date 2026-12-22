"use client";

import { Button, Input } from "@repo/ui";
import type { ValueKind } from "@repo/workflows/definition/saved-values";
import { Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { clearViewerValue, listViewerValues, setViewerValue, type ViewerValueItem } from "@/actions/values/viewer";
import { useActionTransition } from "@/hooks/use-action-transition";
import { requestOrFail } from "@/lib/actions/guard-request";
import { YesNoSelect } from "./yes-no-select";

function ViewerRow({ valueKey, kind, item, onCleared }: { valueKey: string; kind: ValueKind; item: ViewerValueItem; onCleared(): void }) {
  const [value, setValue] = useState(item.value);
  const [saved, setSaved] = useState(item.value);
  const [pending, startTransition] = useActionTransition();
  const label = `Value for ${item.viewerName ?? item.viewerId}`;
  const save = (next: string) =>
    startTransition(async () => {
      const { error } = await requestOrFail(
        () => setViewerValue({ key: valueKey, viewerId: item.viewerId, value: next }),
        (message) => ({ error: message }),
      );
      if (!error) return setSaved(next);
      toast.error(error);
      setValue(saved);
    });

  return (
    <div className="flex items-center gap-2 py-1.5">
      <span className="w-40 shrink-0 truncate text-sm">{item.viewerName ?? `Viewer ${item.viewerId}`}</span>
      {kind === "boolean" ? (
        <YesNoSelect
          label={label}
          value={value}
          disabled={pending}
          onChange={(next) => {
            setValue(next);
            save(next);
          }}
        />
      ) : (
        <Input
          className="min-w-24 flex-1"
          value={value}
          disabled={pending}
          aria-label={label}
          onChange={(e) => setValue(e.target.value)}
          onBlur={() => value !== saved && save(value)}
        />
      )}
      <Button
        variant="ghost"
        size="icon"
        disabled={pending}
        aria-label="Delete their value"
        onClick={() =>
          startTransition(async () => {
            const { error } = await clearViewerValue({ key: valueKey, viewerId: item.viewerId });
            if (error) toast.error(error);
            else onCleared();
          })
        }
      >
        <Trash2 className="h-4 w-4" />
      </Button>
    </div>
  );
}

/** The viewers with a value for one key: the 50 changed last, or found by name. */
export function ViewerList({ valueKey, kind }: { valueKey: string; kind: ValueKind }) {
  const [search, setSearch] = useState("");
  const [viewers, setViewers] = useState<ViewerValueItem[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [loading, startTransition] = useActionTransition();

  useEffect(() => {
    const timer = setTimeout(() => {
      startTransition(async () => {
        const { viewers: found, error } = await requestOrFail(
          () => listViewerValues({ key: valueKey, search }),
          (message) => ({ viewers: [], error: message }),
        );
        if (error) toast.error(error);
        setFailed(error !== null);
        setViewers(found);
      });
    }, 250);
    return () => clearTimeout(timer);
  }, [valueKey, search, startTransition]);

  return (
    <div className="space-y-2 pt-2">
      <Input placeholder="Find a viewer by name" value={search} aria-label="Find a viewer" onChange={(e) => setSearch(e.target.value)} />
      {viewers?.length === 0 && !loading && !failed && (
        <p className="text-muted-foreground text-sm">
          {search.trim() ? "No viewer with that name has one." : "No viewers yet. They show up here once a workflow gives them some."}
        </p>
      )}
      {viewers?.map((item) => (
        <ViewerRow
          key={`${item.viewerId}:${item.updatedAt}`}
          valueKey={valueKey}
          kind={kind}
          item={item}
          onCleared={() => setViewers((all) => all?.filter((v) => v.viewerId !== item.viewerId) ?? null)}
        />
      ))}
    </div>
  );
}
