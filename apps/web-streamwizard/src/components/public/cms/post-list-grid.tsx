import type { ReactNode } from "react";
import { postListHref, type PostList } from "@/lib/cms/post-list";
import { cn } from "@/lib/utils";
import { ContentPagination } from "./content-pagination";
import { IndexCard } from "./index-card";

/** The posts on an author's or category's page, any type. */
export function PostListGrid({
  list,
  path,
  label,
  empty,
  centered = false,
}: {
  list: PostList;
  path: string;
  /** Names the page links: "Pages with posts by Sam". */
  label: string;
  empty: ReactNode;
  /** Under a centered heading the empty text is centered too. */
  centered?: boolean;
}) {
  if (list.cards.length === 0) {
    return (
      <p
        className={cn(
          "max-w-md rounded-2xl border border-dashed border-border p-10 text-center text-muted-foreground [overflow-wrap:anywhere]",
          centered && "mx-auto",
        )}
      >
        {empty}
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-12">
      <ul className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
        {list.cards.map((card) => (
          <li key={card.id} className="flex">
            <IndexCard card={card} />
          </li>
        ))}
      </ul>
      <ContentPagination
        label={label}
        page={list.page}
        pageCount={list.pageCount}
        hrefFor={(page) => postListHref(path, page)}
      />
    </div>
  );
}
