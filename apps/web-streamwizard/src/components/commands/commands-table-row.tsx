"use client";

import { TableCell, Tooltip, TooltipContent, TooltipTrigger } from "@repo/ui";
import type { ReactNode } from "react";
import { OpenRow, OwnCell, type RowOpens, RowName, SelectCell } from "@/components/shared/table/rows";
import type { RowSelection } from "@/hooks/use-selection";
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
  open?: RowOpens;
  /** Left out for one that can't be removed here. */
  selection?: RowSelection;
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

/** In a narrow table each row is a small block: the name and the switch, what it does, and one line with the rest. */
export function CommandTableRow({ name, note, type, text, uses, who, platforms, status, menu, open, selection }: RowProps) {
  const details = [platforms, uses && `${count(uses.year)} ${uses.year === 1 ? "use" : "uses"}`, who !== "Everyone" && who].filter(Boolean);
  return (
    <OpenRow opens={open} isSelected={selection?.isSelected}>
      <SelectCell name={name} selection={selection} />
      <TableCell className="self-center py-0 pl-0 whitespace-normal @4xl:min-w-40 @4xl:py-3">
        <h3 className="font-medium [overflow-wrap:anywhere]">
          <RowName name={name} opens={open} />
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
      <OwnCell className="py-0 @4xl:w-px @4xl:py-2">
        <div className="flex items-center gap-2">{status}</div>
      </OwnCell>
      <OwnCell className="py-0 pl-0 pr-2 @4xl:w-px @4xl:py-2 @4xl:pl-2">{menu}</OwnCell>
    </OpenRow>
  );
}
