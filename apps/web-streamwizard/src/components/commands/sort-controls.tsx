import { Button, cn, IconButton, TableHead } from "@repo/ui";
import { ArrowDown, ArrowUp } from "lucide-react";
import type { ReactNode } from "react";
import type { Sort, SortColumn } from "@/lib/commands/sort";
import { FilterSelect } from "./filters";

type SortProps = { sort: Sort; onSort(sort: Sort): void };

/** The head of a column. Press it to sort by that column, and again to turn it around. */
export function SortHead({ by, sort, onSort, className, children }: SortProps & { by: SortColumn; className?: string; children: ReactNode }) {
  const isActive = sort.by === by;
  const Arrow = isActive && sort.isReversed ? ArrowUp : ArrowDown;
  // The most used comes first, so there the first way is down.
  const isDown = (by === "uses") !== sort.isReversed;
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

const LABELS: Record<SortColumn, string> = { name: "Name", type: "Type", uses: "Most used", who: "Who can use it", platforms: "Works in", status: "On or off" };

/** Where the table has no heads: on a phone. */
export function SortMenu({ sort, onSort, hasDiscord }: SortProps & { hasDiscord: boolean }) {
  const { platforms, ...others } = LABELS;
  const options: Partial<Record<SortColumn, string>> = hasDiscord ? { ...others, platforms } : others;
  return (
    <div className="flex items-center gap-2 border-b py-2 pr-2 pl-4 @4xl:hidden">
      <span className="text-muted-foreground mr-auto text-sm">Sort by</span>
      <FilterSelect label="Sort by" options={options as Record<SortColumn, string>} value={sort.by} onChange={(by) => onSort({ by, isReversed: false })} />
      <IconButton variant="ghost" label="Turn the order around" aria-pressed={sort.isReversed} onClick={() => onSort({ ...sort, isReversed: !sort.isReversed })}>
        {sort.isReversed ? <ArrowUp /> : <ArrowDown />}
      </IconButton>
    </div>
  );
}
