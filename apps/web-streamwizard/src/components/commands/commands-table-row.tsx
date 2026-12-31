"use client";

import { Checkbox, cn, TableCell, TableRow, Tooltip, TooltipContent, TooltipTrigger } from "@repo/ui";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { MouseEvent, ReactNode } from "react";
import type { CommandType } from "@/lib/commands/describe";
import type { AddedCommand } from "@/server/commands/load";
import { TypeLabel } from "./type-label";

export type RowProps = {
  name: string;
  /** Under the name: its other names, or where it comes from. */
  note?: string | null;
  /** Left out for one that can't be read. */
  type?: CommandType | null;
  text: ReactNode;
  /** Null when it isn't counted. */
  uses?: AddedCommand["uses"];
  who?: string;
  /** Left out when everything is in Twitch chat only. */
  platforms?: string | null;
  status?: ReactNode;
  menu: ReactNode;
  /** What the row opens: a window, or a page. Left out when there is nothing to open. */
  open?: (() => void) | string;
  /** Left out for one that can't be removed here. */
  selection?: { isSelected: boolean; onChange(isSelected: boolean): void };
};

const count = (uses: number) => uses.toLocaleString("en-US");

/** The last 12 months, and the last 30 days when you point at it. */
function Uses({ uses }: { uses: NonNullable<RowProps["uses"]> }) {
  return (
    <Tooltip>
      <TooltipTrigger className="cursor-default tabular-nums">{count(uses.year)}</TooltipTrigger>
      <TooltipContent>{count(uses.month)} in the last 30 days</TooltipContent>
    </Tooltip>
  );
}

const NAME_LINK = "focus-visible:ring-ring rounded-sm text-left outline-hidden [overflow-wrap:anywhere] focus-visible:ring-2";

/** The way in for a keyboard. The row around it is a bigger target for a mouse. */
function Name({ name, open }: Pick<RowProps, "name" | "open">) {
  if (!open) return name;
  if (typeof open === "string") {
    return (
      <Link href={open} className={NAME_LINK}>
        {name}
      </Link>
    );
  }
  return (
    <button type="button" className={NAME_LINK} onClick={open}>
      {name}
    </button>
  );
}

/** In a narrow table each row is a small block: the name and the switch, what it does, and one line with the rest. */
export function CommandTableRow({ name, note, type, text, uses, who, platforms, status, menu, open, selection }: RowProps) {
  const router = useRouter();
  const press = ({ target, currentTarget }: MouseEvent<HTMLElement>) => {
    // Not for what does something itself, nor for a menu or a question: React sends their clicks here too.
    if (!open || !(target instanceof Element) || !currentTarget.contains(target) || target.closest("a, button, [data-own-click]")) return;
    if (typeof open === "string") router.push(open);
    else open();
  };
  const details = [platforms, uses && `${count(uses.year)} ${uses.year === 1 ? "use" : "uses"}`, who !== "Everyone" && who].filter(Boolean);
  return (
    <TableRow
      className={cn("grid grid-cols-[2.75rem_minmax(0,1fr)_auto_auto] py-1.5 @4xl:table-row", open && "cursor-pointer")}
      data-state={selection?.isSelected ? "selected" : undefined}
      onClick={press}
    >
      <TableCell data-own-click className="cursor-default self-center p-0 @4xl:w-11">
        {selection && (
          <label className="flex size-11 cursor-pointer items-center justify-center">
            <Checkbox className="border-muted-foreground/60" checked={selection.isSelected} onCheckedChange={(checked) => selection.onChange(checked === true)} aria-label={`Select ${name}`} />
          </label>
        )}
      </TableCell>
      <TableCell className="self-center py-0 pl-0 whitespace-normal @4xl:min-w-40 @4xl:py-3">
        <h3 className="font-medium [overflow-wrap:anywhere]">
          <Name name={name} open={open} />
        </h3>
        {note && <p className="text-muted-foreground hidden text-xs [overflow-wrap:anywhere] @4xl:block">{note}</p>}
      </TableCell>
      <TableCell className="text-muted-foreground hidden @4xl:table-cell">{type && <TypeLabel type={type} />}</TableCell>
      <TableCell className="order-last col-span-full pt-0 pr-4 pl-11 whitespace-normal @4xl:px-2 @4xl:pt-2">
        <div className="text-muted-foreground [overflow-wrap:anywhere] @4xl:text-foreground">{text}</div>
        {type && (
          <div className="text-muted-foreground mt-1.5 flex flex-wrap items-center gap-x-4 text-xs @4xl:hidden [&_svg]:size-3.5">
            <TypeLabel type={type} />
            {details.map((detail) => (
              <span key={String(detail)}>{detail}</span>
            ))}
          </div>
        )}
      </TableCell>
      <TableCell className="text-muted-foreground hidden pr-4 text-right @4xl:table-cell">{uses ? <Uses uses={uses} /> : type && "–"}</TableCell>
      <TableCell className="text-muted-foreground hidden max-w-48 whitespace-normal @4xl:table-cell">{who}</TableCell>
      {platforms !== null && <TableCell className="text-muted-foreground hidden @5xl:table-cell">{platforms}</TableCell>}
      <TableCell data-own-click className="cursor-default self-center py-0 @4xl:w-px @4xl:py-2">
        <div className="flex items-center gap-2">{status}</div>
      </TableCell>
      <TableCell data-own-click className="cursor-default self-center py-0 pl-0 pr-2 @4xl:w-px @4xl:py-2 @4xl:pl-2">{menu}</TableCell>
    </TableRow>
  );
}
