import Link from "next/link";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@repo/ui/components/ui/button";
import { Pagination, PaginationContent, PaginationEllipsis, PaginationItem } from "@repo/ui/components/ui/pagination";
import { pageLinks } from "@/lib/cms/index-pages";

interface ContentPaginationProps {
  /** Names the landmark: "Blog pages". */
  label: string;
  page: number;
  pageCount: number;
  hrefFor: (page: number) => string;
}

/**
 * The pages under a /blog, /guides or /minecraft-challenges grid. Renders
 * nothing when there is only one. Plain links, so a crawler can follow them.
 * A phone gets Previous, "Page 2 of 5" and Next, wider screens the numbers.
 */
export function ContentPagination({ label, page, pageCount, hrefFor }: ContentPaginationProps) {
  if (pageCount <= 1) return null;
  return (
    <Pagination aria-label={label}>
      <PaginationContent className="w-full sm:w-auto">
        <PaginationItem className="flex-1">
          {page > 1 && (
            <Button asChild variant="ghost">
              <Link href={hrefFor(page - 1)} rel="prev">
                <ChevronLeft aria-hidden />
                Previous
              </Link>
            </Button>
          )}
        </PaginationItem>
        <PaginationItem className="text-sm text-muted-foreground tabular-nums sm:hidden">
          Page {page} of {pageCount}
        </PaginationItem>
        {pageLinks(page, pageCount).map((number, index) => (
          <PaginationItem key={number === "gap" ? `gap-${index}` : number} className="hidden sm:block">
            {number === "gap" ? (
              <PaginationEllipsis />
            ) : (
              <Button asChild variant={number === page ? "outline" : "ghost"} size="icon" className="tabular-nums">
                <Link
                  href={hrefFor(number)}
                  aria-label={`Page ${number}`}
                  aria-current={number === page ? "page" : undefined}
                >
                  {number}
                </Link>
              </Button>
            )}
          </PaginationItem>
        ))}
        <PaginationItem className="flex flex-1 justify-end">
          {page < pageCount && (
            <Button asChild variant="ghost">
              <Link href={hrefFor(page + 1)} rel="next">
                Next
                <ChevronRight aria-hidden />
              </Link>
            </Button>
          )}
        </PaginationItem>
      </PaginationContent>
    </Pagination>
  );
}
