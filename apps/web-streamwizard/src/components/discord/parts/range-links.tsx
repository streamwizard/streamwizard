import Link from "next/link";
import { cn } from "@/lib/utils";

interface Range {
  key: string;
  label: string;
}

interface RangeLinksProps {
  path: string;
  ranges: readonly Range[];
  current: Range;
  /** For a screen reader: what the ranges are about. */
  label: string;
}

/** How far back to look. In the address (`?range=`), so a reload and the Back button keep it. */
export function RangeLinks({ path, ranges, current, label }: RangeLinksProps) {
  return (
    <nav aria-label={label} className="bg-muted inline-flex rounded-lg p-1">
      {ranges.map((range) => (
        <Link
          key={range.key}
          href={`${path}?range=${range.key}`}
          scroll={false}
          aria-current={range.key === current.key ? "page" : undefined}
          data-record="true"
          className={cn(
            "focus-visible:ring-ring/50 inline-flex h-10 items-center rounded-md px-3 text-sm whitespace-nowrap outline-none focus-visible:ring-[3px] md:h-7",
            range.key === current.key ? "bg-background font-medium shadow-sm" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {range.label}
        </Link>
      ))}
    </nav>
  );
}
