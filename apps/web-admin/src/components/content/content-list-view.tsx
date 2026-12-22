"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { BookOpen, Box, Copy, FilePlus2, Newspaper, RotateCcw, Search, SearchX } from "lucide-react";
import { toast } from "sonner";
import { CONTENT_TYPES, contentPath } from "@repo/cms";
import {
  Badge,
  Button,
  Card,
  CardContent,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  Input,
  NativeSelect,
  NativeSelectOption,
} from "@repo/ui";
import { createContentAction, untrashContentAction } from "@/actions/cms/content";
import { ScheduleBadges } from "@/components/content/schedule-badges";
import { PageTabs } from "@/components/shared/page/page-tabs";
import { TicketFiltersForm } from "@/components/shared/ticket-filters-form";
import { DataList, type DataColumn } from "@/components/shared/data-list";
import { FilterPanel } from "@/components/shared/filter-panel";
import { PageHeader } from "@/components/shared/page/page-header";
import { LocalTime } from "@/components/shared/local-time";
import { SearchMatch, type SearchMatchText } from "@/components/shared/search-match";
import { CONTENT_STATUS_LABELS, CONTENT_TYPE_LABELS } from "@/lib/cms/content-types";
import type { ContentType } from "@/lib/cms/draft";
import { defaultListSort, listSortOptions, type ListSort } from "@/lib/cms/list-sort";
import { listViews } from "@/lib/cms/list-views";
import type { Counted } from "@/lib/cms/post-stats";
import {
  REVIEW_FILTER_STATES,
  REVIEW_LABELS,
  reviewBadge,
  reviewLabel,
  type Review,
  type ReviewState,
} from "@/lib/cms/review";
import { startsFor } from "@/lib/cms/editor/templates";
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@/components/shared/responsive-dialog";
import type { PickerOption } from "./editor/chip-picker";
import { useActionTransition } from "@/hooks/use-action-transition";
import { useDuplicateContent } from "@/hooks/use-duplicate-content";
import { guardRequest } from "@/lib/actions/guard-request";
import { cn } from "@/lib/utils";

/** What a new post starts from. Blank is a template like any other. */
function TemplatePicker({
  type,
  onClose,
  onPick,
}: {
  type: ContentType | null;
  onClose: () => void;
  onPick: (type: ContentType, templateId: string) => void;
}) {
  return (
    <ResponsiveDialog open={type !== null} onOpenChange={(open) => !open && onClose()}>
      <ResponsiveDialogContent className="sm:max-w-lg">
        <ResponsiveDialogHeader>
          <ResponsiveDialogTitle>{CONTENT_TYPE_LABELS[type ?? "blog"].create}</ResponsiveDialogTitle>
          <ResponsiveDialogDescription>
            Start from a shape, or from nothing. Everything in a template can be changed or deleted.
          </ResponsiveDialogDescription>
        </ResponsiveDialogHeader>
        <ul className="space-y-2">
          {(type ? startsFor(type) : []).map(({ type: starts, template }) => (
            <li key={template.id}>
              <button
                type="button"
                onClick={() => onPick(starts, template.id)}
                className="w-full rounded-lg border p-3 text-left hover:bg-muted"
              >
                <span className="block text-sm font-medium">
                  {template.name}
                  {starts !== type && (
                    <Badge variant="outline" className="ml-2">
                      {CONTENT_TYPE_LABELS[starts].badge}
                    </Badge>
                  )}
                </span>
                <span className="block text-sm text-muted-foreground">{template.description}</span>
              </button>
            </li>
          ))}
        </ul>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}

export interface ContentListFilters {
  search?: string;
  type?: ContentType;
  status?: ContentRow["status"] | "schedule_failed" | "changed";
  /** Only the states worth filtering by: every post that isn't in review is 'none'. */
  reviewState?: Exclude<ReviewState, "none">;
  authorId?: string;
  categoryId?: string;
  sort: ListSort;
  trash: boolean;
}

export interface ContentRow {
  id: string;
  type: ContentType;
  status: "draft" | "scheduled" | "published" | "archived";
  review: Review;
  title: string;
  slug: string;
  /** Where the search found it. Null when the list isn't a search. */
  match: SearchMatchText | null;
  updatedAt: string;
  publishAt: string | null;
  scheduleError: string | null;
  /** How long a scheduled post is over its time, null while it isn't. */
  lateMinutes: number | null;
  unpublishedChanges: boolean;
  authors: string[];
  /** The last 30 days: views, and the share of readers who got to 75% of the text. Null when it was never counted. */
  reading: { views: number; finished: string | null } | null;
}

const SELECT = "h-11 text-base md:h-9 md:text-sm";

/** The create buttons, least common first: the blog post is the main one. */
const CREATE_BUTTONS = [
  { type: "challenge", icon: Box, variant: "outline" },
  { type: "guide", icon: BookOpen, variant: "outline" },
  { type: "blog", icon: Newspaper, variant: "default" },
] as const satisfies readonly { type: ContentType; icon: unknown; variant: "outline" | "default" }[];

function Restore({ row }: { row: ContentRow }) {
  const router = useRouter();
  const [pending, start] = useActionTransition();
  return (
    <Button
      variant="ghost"
      size="sm"
      className="h-11 md:h-8"
      disabled={pending}
      onClick={() =>
        start(async () => {
          const result = await untrashContentAction(row.id);
          if (result.error) return void toast.error(result.error);
          toast.success("Restored as a draft.");
          router.refresh();
        })
      }
    >
      <RotateCcw aria-hidden />
      Restore
    </Button>
  );
}

function Duplicate({ row }: { row: ContentRow }) {
  const [pending, duplicate] = useDuplicateContent(row.id);
  return (
    // Its name shows on the phone card; in the table every row would repeat it.
    <Button
      variant="ghost"
      size="sm"
      className="h-11 @max-2xl:border @2xl:w-11 @2xl:px-0 md:h-8 md:@2xl:w-8"
      aria-label={`Duplicate ${row.title.trim() || "Untitled"}`}
      title="Duplicate"
      disabled={pending}
      onClick={() => duplicate()}
    >
      <Copy aria-hidden />
      <span className="@2xl:hidden">Duplicate</span>
    </Button>
  );
}

export function ContentListView({
  rows,
  total,
  page,
  pageSize,
  filters,
  authors,
  categories,
  myAuthorId,
  viewsCounted,
  startNew,
}: {
  rows: ContentRow[];
  total: number;
  page: number;
  pageSize: number;
  filters: ContentListFilters;
  authors: PickerOption[];
  categories: PickerOption[];
  /** The author profile of the admin who is looking, for the "My drafts" view. */
  myAuthorId: string | null;
  /** When the views in the list were counted. Null when none were. */
  viewsCounted: Counted | null;
  /** Opens with the template picker for this type, for "New guide" in the command palette. */
  startNew?: ContentType;
}) {
  const router = useRouter();
  const [creating, setCreating] = useState<ContentType | null>(null);
  /** Which kind of post the template picker is open for. */
  const [templateFor, setTemplateFor] = useState<ContentType | null>(startNew ?? null);
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const defaultSort = defaultListSort(!!filters.search);
  const activeFilters =
    [filters.type, filters.status, filters.reviewState, filters.authorId, filters.categoryId].filter(Boolean)
      .length +
    (filters.sort !== defaultSort ? 1 : 0);
  const filtered = !!(filters.search || activeFilters);

  /** The filters as they are in the address, but for the search and the order. */
  const params = {
    type: filters.type,
    status: filters.status,
    review: filters.reviewState,
    author: filters.authorId,
    category: filters.categoryId,
    trash: filters.trash ? "1" : undefined,
  };
  const query = (overrides: Record<string, string | undefined>) => {
    const next = new URLSearchParams();
    const values: Record<string, string | undefined> = {
      q: filters.search,
      ...params,
      sort: filters.sort !== defaultSort ? filters.sort : undefined,
      ...overrides,
    };
    for (const [key, value] of Object.entries(values)) if (value) next.set(key, value);
    const search = next.toString();
    return search ? `/content?${search}` : "/content";
  };

  const create = async (type: ContentType, templateId?: string) => {
    setCreating(type);
    setTemplateFor(null);
    const result = await guardRequest(() => createContentAction(type, templateId));
    if (!result) return setCreating(null);
    if (result.error || !result.id) {
      setCreating(null);
      return void toast.error(result.error ?? "Couldn't create the draft.");
    }
    // Back goes to the list, not to the template picker it opened with.
    router[startNew ? "replace" : "push"](`/content/${result.id}`);
  };

  const columns: DataColumn<ContentRow>[] = [
    {
      key: "title",
      header: "Title",
      mobile: "title",
      className: "max-w-96",
      cell: (row) => (
        <span className="min-w-0">
          <span className="block truncate">
            {row.title.trim() || <em className="text-muted-foreground">Untitled</em>}
          </span>
          <span className="block truncate text-xs font-normal text-muted-foreground">
            {contentPath(row.type, row.slug)}
          </span>
          {row.match && <SearchMatch match={row.match} className="mt-1 line-clamp-2 whitespace-normal" />}
        </span>
      ),
    },
    {
      key: "type",
      header: "Type",
      mobile: "badge",
      cell: (row) => (
        <Badge variant="outline" className="text-xs">
          {CONTENT_TYPE_LABELS[row.type].badge}
        </Badge>
      ),
    },
    {
      key: "status",
      header: "Status",
      mobile: "badge",
      cell: (row) => (
        <span className="flex flex-wrap gap-1">
          <Badge variant={row.status === "published" ? "default" : "secondary"} className="text-xs">
            {CONTENT_STATUS_LABELS[row.status]}
          </Badge>
          {row.status === "scheduled" && row.publishAt && (
            <LocalTime iso={row.publishAt} className="text-xs text-muted-foreground" />
          )}
          {row.review.state !== "none" && (
            <Badge variant={reviewBadge(row.review)} className="text-xs">
              {reviewLabel(row.review)}
            </Badge>
          )}
          {row.unpublishedChanges && (
            <Badge variant="outline" className="text-xs">
              Unpublished changes
            </Badge>
          )}
          <ScheduleBadges lateMinutes={row.lateMinutes} error={row.scheduleError} />
        </span>
      ),
    },
    {
      key: "authors",
      header: "Authors",
      className: "max-w-48 truncate text-muted-foreground",
      cell: (row) => (row.authors.length ? row.authors.join(", ") : "–"),
    },
    {
      key: "views",
      header: "Views, 30 days",
      // A narrow table has no room for it without scrolling sideways.
      headClassName: "hidden text-right @4xl:table-cell",
      className: "hidden text-right text-muted-foreground tabular-nums @4xl:table-cell",
      cell: ({ reading }) =>
        reading ? (
          <>
            <span className="text-foreground">{reading.views.toLocaleString("en-US")}</span>
            {reading.finished && <span className="block text-xs">{reading.finished} got to 75%</span>}
          </>
        ) : (
          "–"
        ),
    },
    {
      key: "updated",
      header: "Edited",
      headClassName: "text-right",
      className: "text-right text-muted-foreground",
      cell: (row) => (
        <LocalTime iso={row.updatedAt} format="relative" className="whitespace-nowrap tabular-nums" />
      ),
    },
  ];

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={filters.trash ? "Trash" : "Posts"}
        description={
          filters.trash
            ? "Posts, guides and challenges you moved to the trash, and drafts that stayed empty for a day. Restore one to bring it back as a draft."
            : "Blog posts, guides and Minecraft challenges for streamwizard.org."
        }
      >
        {!filters.trash && (
          <>
            {CREATE_BUTTONS.map(({ type, icon: Icon, variant }) => (
              <Button
                key={type}
                variant={variant}
                className="h-11 md:h-9"
                disabled={creating !== null}
                onClick={() => setTemplateFor(type)}
              >
                <Icon aria-hidden />
                {creating === type ? "Creating…" : CONTENT_TYPE_LABELS[type].create}
              </Button>
            ))}
          </>
        )}
      </PageHeader>

      <TemplatePicker
        type={templateFor}
        onClose={() => {
          setTemplateFor(null);
          if (startNew) router.replace(query({}));
        }}
        onPick={(type, templateId) => void create(type, templateId)}
      />

      <PageTabs label="Views" variant="pills" tabs={listViews(params, myAuthorId)} />

      <TicketFiltersForm
        action="/content"
        values={{
          q: filters.search ?? "",
          type: filters.type ?? "",
          status: filters.status ?? "",
          review: filters.reviewState ?? "",
          author: filters.authorId ?? "",
          category: filters.categoryId ?? "",
          sort: filters.sort === defaultSort ? "" : filters.sort,
        }}
        className="flex flex-wrap items-center gap-2 [&_[data-slot=native-select-wrapper]]:w-full sm:[&_[data-slot=native-select-wrapper]]:w-auto"
      >
        {filters.trash && <input type="hidden" name="trash" value="1" />}
        <Input
          name="q"
          defaultValue={filters.search}
          placeholder="Search posts, or paste a link"
          aria-label="Search posts"
          className="h-11 basis-full md:h-9 lg:min-w-64 lg:flex-1"
        />
        <Button type="submit" variant="secondary" className="h-11 md:h-9">
          <Search aria-hidden />
          Search
        </Button>
        <FilterPanel activeCount={activeFilters}>
          <NativeSelect
            name="type"
            defaultValue={filters.type ?? ""}
            aria-label="Type"
            className={`${SELECT} w-full sm:w-36`}
          >
            <NativeSelectOption value="">All types</NativeSelectOption>
            {CONTENT_TYPES.map((type) => (
              <NativeSelectOption key={type} value={type}>
                {CONTENT_TYPE_LABELS[type].plural}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <NativeSelect
            name="status"
            defaultValue={filters.status ?? ""}
            aria-label="Status"
            className={`${SELECT} w-full sm:w-36`}
          >
            <NativeSelectOption value="">Any status</NativeSelectOption>
            {Object.entries(CONTENT_STATUS_LABELS).map(([value, label]) => (
              <NativeSelectOption key={value} value={value}>
                {label}
              </NativeSelectOption>
            ))}
            <NativeSelectOption value="schedule_failed">Schedule failed</NativeSelectOption>
            <NativeSelectOption value="changed">Changed since publish</NativeSelectOption>
          </NativeSelect>
          <NativeSelect
            name="review"
            defaultValue={filters.reviewState ?? ""}
            aria-label="Review"
            className={`${SELECT} w-full sm:w-44`}
          >
            <NativeSelectOption value="">Any review state</NativeSelectOption>
            {REVIEW_FILTER_STATES.map((state) => (
              <NativeSelectOption key={state} value={state}>
                {REVIEW_LABELS[state]}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <NativeSelect
            name="author"
            defaultValue={filters.authorId ?? ""}
            aria-label="Author"
            className={`${SELECT} w-full sm:w-40`}
          >
            <NativeSelectOption value="">Any author</NativeSelectOption>
            {authors.map((author) => (
              <NativeSelectOption key={author.id} value={author.id}>
                {author.label}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <NativeSelect
            name="category"
            defaultValue={filters.categoryId ?? ""}
            aria-label="Category"
            className={`${SELECT} w-full sm:w-40`}
          >
            <NativeSelectOption value="">Any category</NativeSelectOption>
            {categories.map((category) => (
              <NativeSelectOption key={category.id} value={category.id}>
                {category.label}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <NativeSelect
            name="sort"
            defaultValue={filters.sort === defaultSort ? "" : filters.sort}
            aria-label="Sort"
            className={`${SELECT} w-full sm:w-44`}
          >
            {listSortOptions(!!filters.search)
              // The default has no value, and its own key keeps it chosen when a search changes what it is.
              .map(({ value, label }) => ({ value: value === defaultSort ? "" : value, label }))
              .map(({ value, label }) => (
                <NativeSelectOption key={value} value={value}>
                  {label}
                </NativeSelectOption>
              ))}
          </NativeSelect>
        </FilterPanel>
        {filtered && (
          <Button variant="ghost" className="h-11 md:h-9" asChild>
            <Link href={filters.trash ? "/content?trash=1" : "/content"}>Clear</Link>
          </Button>
        )}
      </TicketFiltersForm>

      {rows.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">{filtered ? <SearchX /> : <FilePlus2 />}</EmptyMedia>
            <EmptyTitle>
              {filtered ? "Nothing matches" : filters.trash ? "The trash is empty" : "No posts yet"}
            </EmptyTitle>
            <EmptyDescription>
              {filtered
                ? "Every word has to match. Try fewer words or another filter."
                : filters.trash
                  ? "Posts you move to the trash show up here."
                  : "Start with a guide that answers a question streamers ask you a lot."}
            </EmptyDescription>
          </EmptyHeader>
          {filtered && (
            <EmptyContent>
              <Button variant="outline" className="h-11 md:h-8" asChild>
                <Link href={filters.trash ? "/content?trash=1" : "/content"}>Clear filters</Link>
              </Button>
            </EmptyContent>
          )}
        </Empty>
      ) : (
        <Card className="py-0">
          <CardContent className="px-0 sm:px-2">
            <DataList
              rows={rows}
              rowKey={(row) => row.id}
              rowHref={filters.trash ? undefined : (row) => `/content/${row.id}`}
              columns={columns}
              actions={(row) => (filters.trash ? <Restore row={row} /> : <Duplicate row={row} />)}
            />
          </CardContent>
        </Card>
      )}

      {viewsCounted && (
        <p className={cn("text-xs", viewsCounted.late ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground")}>
          {viewsCounted.late && "The daily count of views hasn't worked lately. "}
          Views counted <LocalTime iso={viewsCounted.at} format="short" />.
        </p>
      )}

      {rows.length > 0 && pages > 1 && (
        <nav className="flex flex-wrap items-center justify-between gap-2 text-sm" aria-label="Pagination">
          <span className="text-muted-foreground tabular-nums">
            {total} post{total === 1 ? "" : "s"} · page {page} of {pages}
          </span>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" className="h-11 md:h-8" asChild={page > 1} disabled={page <= 1}>
              {page > 1 ? <Link href={query({ page: String(page - 1) })}>Previous</Link> : <span>Previous</span>}
            </Button>
            <Button variant="outline" size="sm" className="h-11 md:h-8" asChild={page < pages} disabled={page >= pages}>
              {page < pages ? <Link href={query({ page: String(page + 1) })}>Next</Link> : <span>Next</span>}
            </Button>
          </div>
        </nav>
      )}
    </div>
  );
}
