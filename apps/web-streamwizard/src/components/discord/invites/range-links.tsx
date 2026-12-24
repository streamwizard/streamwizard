import Link from "next/link";
import { DEFAULT_INVITE_RANGE, INVITE_RANGES, type InviteRange } from "@/lib/discord/invites/ranges";
import { cn } from "@/lib/utils";

/** How far back to count. In the address, so a reload and the Back button keep it. */
export function RangeLinks({ path, current }: { path: string; current: InviteRange }) {
  return (
    <nav aria-label="Joined in" className="bg-muted inline-flex rounded-lg p-1">
      {INVITE_RANGES.map((range) => (
        <Link
          key={range.key}
          href={range === DEFAULT_INVITE_RANGE ? path : `${path}?range=${range.key}`}
          scroll={false}
          aria-current={range === current ? "page" : undefined}
          data-record="true"
          className={cn(
            "focus-visible:ring-ring/50 inline-flex h-10 items-center rounded-md px-3 text-sm whitespace-nowrap outline-none focus-visible:ring-[3px] md:h-7",
            range === current ? "bg-background font-medium shadow-sm" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {range.label}
        </Link>
      ))}
    </nav>
  );
}
