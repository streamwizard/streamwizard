import { Button, cn, IconButton, TableHead } from "@repo/ui";
import { ArrowDown, ArrowUp } from "lucide-react";
import type { ReactNode } from "react";
import type { Sort } from "@/lib/sort-rows";
import { FilterSelect } from "./filters";

type SortProps<Column extends string> = { sort: Sort<Column>; onSort(sort: Sort<Column>): void };

type SortHeadProps<Column extends string> = SortProps<Column> & {
  by: Column;
  /** The first press gives the most or the newest first. */
  isMostFirst?: boolean;
  className?: string;
  children: ReactNode;
};

/** The head of a column. Press it to sort by that column, and again to turn it around. */
export function SortHead<Column extends string>({ by, sort, onSort, isMostFirst = false, className, children }: SortHeadProps<Column>) {
  const isActive = sort.by === by;
  const Arrow = isActive && sort.isReversed ? ArrowUp : ArrowDown;
  const isDown = isMostFirst !== sort.isReversed;
  return (
    <TableHead className={className} aria-sort={isActive ? (isDown ? "descending" : "ascending") : "none"}>
      <Button
        variant="ghost"
        size="sm"
        className={cn("group/sort -mx-2 gap-1 px-2!", isActive ? "text-foreground" : "text-muted-foreground")}
        onClick={() => onSort({ by, isReversed: isActive && !sort.isReversed })}
      >
        {children}
        <Arrow className={cn("size-3.5", !isActive && "opacity-0 group-hover/sort:opacity-60 group-focus-visible/sort:opacity-60")} aria-hidden />
      </Button>
    </TableHead>
  );
}

/** Where the table has no heads: on a phone. */
export function SortMenu<Column extends string>({ sort, onSort, options }: SortProps<Column> & { options: Partial<Record<Column, string>> }) {
  return (
    <div className="flex items-center gap-2 border-b py-2 pr-2 pl-4 @4xl:hidden">
      <span className="text-muted-foreground mr-auto text-sm">Sort by</span>
      <FilterSelect label="Sort by" options={options as Record<Column, string>} value={sort.by} onChange={(by) => onSort({ by, isReversed: false })} />
      <IconButton variant="ghost" label="Turn the order around" aria-pressed={sort.isReversed} onClick={() => onSort({ ...sort, isReversed: !sort.isReversed })}>
        {sort.isReversed ? <ArrowUp /> : <ArrowDown />}
      </IconButton>
    </div>
  );
}
