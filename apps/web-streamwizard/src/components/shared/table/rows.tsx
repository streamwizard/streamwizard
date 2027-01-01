"use client";

import { Checkbox, cn, TableCell, TableHead, TableRow } from "@repo/ui";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { ComponentProps, MouseEvent } from "react";
import type { RowSelection } from "@/hooks/use-selection";

// The parts of a row in a table of things the streamer made: tick it, or press it anywhere to open it.

/** What a row opens: a window, or a page. Left out when there is nothing to open. */
export type RowOpens = (() => void) | string;

const TICK = "flex size-11 cursor-pointer items-center justify-center";

type SelectAllHeadProps = { label: string; isAll: boolean; isSome: boolean; disabled: boolean; onPress(): void };

export function SelectAllHead({ label, isAll, isSome, disabled, onPress }: SelectAllHeadProps) {
  return (
    <TableHead className="w-11 p-0">
      <label className={TICK}>
        <Checkbox className="border-muted-foreground/60" checked={isAll || (isSome && "indeterminate")} disabled={disabled} onCheckedChange={onPress} aria-label={label} />
      </label>
    </TableHead>
  );
}

/** `selection` is left out for a row that can't be ticked. */
export function SelectCell({ name, selection }: { name: string; selection?: RowSelection }) {
  return (
    <OwnCell className="p-0 @4xl:w-11">
      {selection && (
        <label className={TICK}>
          <Checkbox className="border-muted-foreground/60" checked={selection.isSelected} onCheckedChange={(checked) => selection.onChange(checked === true)} aria-label={`Select ${name}`} />
        </label>
      )}
    </OwnCell>
  );
}

/** A cell with something to press in it. A press next to that doesn't open the row. */
export function OwnCell({ className, ...props }: ComponentProps<typeof TableCell>) {
  return <TableCell data-own-click className={cn("cursor-default self-center", className)} {...props} />;
}

type OpenRowProps = ComponentProps<typeof TableRow> & { opens?: RowOpens; isSelected?: boolean };

/** In a narrow table it is a small block: the box to tick, the name, the switch and the menu on the first line. */
export function OpenRow({ opens, isSelected, className, ...props }: OpenRowProps) {
  const router = useRouter();
  const press = ({ target, currentTarget }: MouseEvent<HTMLElement>) => {
    // Not for what does something itself, nor for a menu or a question: React sends their clicks here too.
    if (!opens || !(target instanceof Element) || !currentTarget.contains(target) || target.closest("a, button, [data-own-click]")) return;
    if (typeof opens === "string") router.push(opens);
    else opens();
  };
  return (
    <TableRow
      className={cn("grid grid-cols-[2.75rem_minmax(0,1fr)_auto_auto] py-1.5 @4xl:table-row", opens && "cursor-pointer", className)}
      data-state={isSelected ? "selected" : undefined}
      onClick={press}
      {...props}
    />
  );
}

const NAME_LINK = "focus-visible:ring-ring rounded-sm text-left outline-hidden [overflow-wrap:anywhere] focus-visible:ring-2";

/** The way in for a keyboard. The row around it is a bigger target for a mouse. */
export function RowName({ name, opens }: { name: string; opens?: RowOpens }) {
  if (!opens) return name;
  if (typeof opens === "string") {
    return (
      <Link href={opens} className={NAME_LINK}>
        {name}
      </Link>
    );
  }
  return (
    <button type="button" className={NAME_LINK} onClick={opens}>
      {name}
    </button>
  );
}
