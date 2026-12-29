"use client";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
  IconButton,
  Input,
  Skeleton,
} from "@repo/ui";
import type { ValueKind } from "@repo/workflows/definition/saved-values";
import { Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { clearViewerValue, listViewerValues, setViewerValue, type ViewerValueItem } from "@/actions/values/viewer";
import { useActionTransition } from "@/hooks/use-action-transition";
import { requestOrFail } from "@/lib/actions/guard-request";
import { YesNoSelect } from "./yes-no-select";

type ViewerRowProps = { valueKey: string; name: string; kind: ValueKind; item: ViewerValueItem; onCleared(): void };

function ViewerRow({ valueKey, name, kind, item, onCleared }: ViewerRowProps) {
  const [value, setValue] = useState(item.value);
  const [saved, setSaved] = useState(item.value);
  const [pending, startTransition] = useActionTransition();
  const viewer = item.viewerName ?? `Viewer ${item.viewerId}`;
  const label = `${name} of ${viewer}`;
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

  const clear = () =>
    startTransition(async () => {
      const { error } = await clearViewerValue({ key: valueKey, viewerId: item.viewerId });
      if (error) toast.error(error);
      else onCleared();
    });

  return (
    <li className="flex items-center gap-2 py-1.5">
      <span className="min-w-0 flex-1 truncate text-sm">{viewer}</span>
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
          className={`h-11 md:h-9 ${kind === "number" ? "w-24 text-right tabular-nums" : "w-40"}`}
          value={value}
          disabled={pending}
          aria-label={label}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
          onBlur={() => value !== saved && save(value)}
        />
      )}
      <AlertDialog>
        <AlertDialogTrigger asChild>
          <IconButton label={`Delete ${label}`} variant="ghost" disabled={pending}>
            <Trash2 />
          </IconButton>
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {label}?</AlertDialogTitle>
            <AlertDialogDescription>They start over the next time a workflow gives them some. You can&apos;t undo this.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction onClick={clear}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </li>
  );
}

/** The viewers with a value for one key: the 50 changed last, or found by name. */
export function ViewerList({ valueKey, name, kind }: { valueKey: string; name: string; kind: ValueKind }) {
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
        setFailed(error !== null);
        setViewers(found);
      });
    }, 250);
    return () => clearTimeout(timer);
  }, [valueKey, search, startTransition]);

  const searching = search.trim() !== "";
  return (
    <div className="mt-4 space-y-3 border-t pt-4">
      {(searching || viewers === null || viewers.length > 0) && (
        <Input className="h-11 md:h-9" placeholder="Find a viewer" value={search} aria-label="Find a viewer" onChange={(e) => setSearch(e.target.value)} />
      )}
      {viewers === null && (
        <div className="space-y-2" role="status" aria-label="Loading viewers">
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-9 w-full" />
        </div>
      )}
      {failed && !loading && (
        <p role="alert" className="text-destructive text-sm">
          Couldn&apos;t load your viewers. Close this list and open it again.
        </p>
      )}
      {viewers?.length === 0 && !loading && !failed && (
        <p className="text-muted-foreground text-sm">
          {searching ? "Nobody with that name has one." : "Nobody has one yet. Viewers show up here once a workflow gives them one."}
        </p>
      )}
      {viewers && viewers.length > 0 && (
        <ul className="divide-y">
          {viewers.map((item) => (
            <ViewerRow
              key={`${item.viewerId}:${item.updatedAt}`}
              valueKey={valueKey}
              name={name}
              kind={kind}
              item={item}
              onCleared={() => setViewers((all) => all?.filter((v) => v.viewerId !== item.viewerId) ?? null)}
            />
          ))}
        </ul>
      )}
      {!searching && viewers !== null && viewers.length >= 50 && <p className="text-muted-foreground text-sm">These are the 50 that changed last. Search to find someone else.</p>}
    </div>
  );
}
