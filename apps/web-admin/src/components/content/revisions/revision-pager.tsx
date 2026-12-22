import Link from "next/link";
import { Button } from "@repo/ui/components/ui/button";

/** Newer and older versions. Nothing when they all fit on one page. */
export function RevisionPager({ contentId, page, hasOlder }: { contentId: string; page: number; hasOlder: boolean }) {
  if (page === 1 && !hasOlder) return null;
  const link = (label: string, target: number, enabled: boolean) => (
    <Button variant="outline" size="sm" className="h-11 md:h-8" asChild={enabled} disabled={!enabled}>
      {enabled ? <Link href={`/content/${contentId}/revisions?page=${target}`}>{label}</Link> : <span>{label}</span>}
    </Button>
  );
  return (
    <nav aria-label="Pages of versions" className="flex items-center justify-between gap-3 text-sm">
      <span className="text-muted-foreground">
        Page {page}
        {!hasOlder && ", the oldest versions"}
      </span>
      <span className="flex gap-2">
        {link("Newer", page - 1, page > 1)}
        {link("Older", page + 1, hasOlder)}
      </span>
    </nav>
  );
}
