"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Images, Pencil, Search, SearchX, Upload } from "lucide-react";
import {
  Button,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  Input,
} from "@repo/ui";
import { TicketFiltersForm } from "@/components/shared/ticket-filters-form";
import { PageHeader } from "@/components/shared/page/page-header";
import type { CmsMediaItem } from "@/lib/cms/media/media-items";
import { ImageUploadDialog } from "./image-upload-dialog";
import { ImageUsesDialog } from "./image-uses";
import { AltDialog } from "./media/alt-dialog";
import { FillAltDialog } from "./media/fill-alt-dialog";
import { FocusDialog } from "./media/focus-dialog";
import { MediaCard, type LibraryItem } from "./media/media-card";
import { UploadSeveralDialog } from "./media/upload-several-dialog";
import { ReplaceImageDialog } from "./replace-image-dialog";

interface MediaLibraryProps {
  items: LibraryItem[];
  total: number;
  page: number;
  pageSize: number;
  search?: string;
  /** Only the images that need alt text are listed. */
  needsAlt: boolean;
  /** How many in the whole library need it. */
  withoutAlt: number;
  uploadsEnabled: boolean;
}

/** Every CMS image: covers, inline images, OG images and avatars. */
export function MediaLibrary({
  items,
  total,
  page,
  pageSize,
  search,
  needsAlt,
  withoutAlt,
  uploadsEnabled,
}: MediaLibraryProps) {
  const router = useRouter();
  const [uploadOpen, setUploadOpen] = useState(false);
  const [severalOpen, setSeveralOpen] = useState(false);
  const [fillOpen, setFillOpen] = useState(false);
  const [editing, setEditing] = useState<CmsMediaItem | null>(null);
  const [showingUses, setShowingUses] = useState<LibraryItem | null>(null);
  const [focusing, setFocusing] = useState<CmsMediaItem | null>(null);
  const [replacing, setReplacing] = useState<LibraryItem | null>(null);
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const refresh = () => router.refresh();

  const withoutSearch = needsAlt ? "/content/media?alt=missing" : "/content/media";
  const href = (filters: { needsAlt?: boolean; page?: number }) => {
    const next = new URLSearchParams();
    if (search) next.set("q", search);
    if (filters.needsAlt ?? needsAlt) next.set("alt", "missing");
    if (filters.page) next.set("page", String(filters.page));
    return `/content/media?${next}`;
  };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Media"
        description="Images for blog posts, guides and author avatars. See where each one is used, and delete the ones that aren't."
      >
        <Button className="h-11 md:h-9" onClick={() => setUploadOpen(true)} disabled={!uploadsEnabled}>
          <Upload aria-hidden />
          Upload
        </Button>
        <Button
          variant="outline"
          className="h-11 md:h-9"
          onClick={() => setSeveralOpen(true)}
          disabled={!uploadsEnabled}
        >
          <Images aria-hidden />
          Upload several
        </Button>
      </PageHeader>

      {!uploadsEnabled && (
        <p className="rounded-md border border-dashed p-3 text-sm text-muted-foreground">
          Uploads need R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_ASSETS_BUCKET and NEXT_PUBLIC_CDN_URL
          in this environment.
        </p>
      )}

      <TicketFiltersForm action="/content/media" className="flex flex-wrap items-center gap-2">
        <Input
          name="q"
          defaultValue={search}
          placeholder="File name or alt text"
          aria-label="Search images"
          className="h-11 basis-full md:h-9 lg:basis-64 lg:flex-1"
        />
        {needsAlt && <input type="hidden" name="alt" value="missing" />}
        <Button type="submit" variant="secondary" className="h-11 md:h-9">
          <Search aria-hidden />
          Search
        </Button>
        {search && (
          <Button variant="ghost" className="h-11 md:h-9" asChild>
            <Link href={withoutSearch}>Clear</Link>
          </Button>
        )}
      </TicketFiltersForm>

      {(withoutAlt > 0 || needsAlt) && (
        <div className="flex flex-wrap items-center gap-2">
          <Button variant={needsAlt ? "secondary" : "outline"} className="h-11 md:h-8" size="sm" asChild>
            <Link href={href({ needsAlt: !needsAlt })}>
              {needsAlt ? "Show all images" : `Needs alt text (${withoutAlt})`}
            </Link>
          </Button>
          {withoutAlt > 0 && (
            <Button variant="outline" className="h-11 md:h-8" size="sm" onClick={() => setFillOpen(true)}>
              <Pencil aria-hidden />
              Write them one by one
            </Button>
          )}
        </div>
      )}

      {items.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">{search ? <SearchX /> : <Images />}</EmptyMedia>
            <EmptyTitle>
              {search ? "No images match" : needsAlt ? "Every image has alt text" : "No images yet"}
            </EmptyTitle>
            <EmptyDescription>
              {search
                ? "Try a shorter search."
                : needsAlt
                  ? "Or is marked as decorative."
                  : "Upload a cover or a screenshot to get started."}
            </EmptyDescription>
          </EmptyHeader>
          {search && (
            <EmptyContent>
              <Button variant="outline" className="h-11 md:h-8" asChild>
                <Link href={withoutSearch}>Clear search</Link>
              </Button>
            </EmptyContent>
          )}
        </Empty>
      ) : (
        <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
          {items.map((item) => (
            <MediaCard
              key={item.id}
              item={item}
              onEdit={() => setEditing(item)}
              onShowUses={() => setShowingUses(item)}
              onFocus={() => setFocusing(item)}
              onReplace={uploadsEnabled ? () => setReplacing(item) : undefined}
              onChanged={refresh}
            />
          ))}
        </ul>
      )}

      {items.length > 0 && (
        <nav className="flex flex-wrap items-center justify-between gap-2 text-sm" aria-label="Pagination">
          <span className="text-muted-foreground tabular-nums">
            {total} image{total === 1 ? "" : "s"}
            {pages > 1 && ` · page ${page} of ${pages}`}
          </span>
          {pages > 1 && (
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" className="h-11 md:h-8" asChild={page > 1} disabled={page <= 1}>
                {page > 1 ? <Link href={href({ page: page - 1 })}>Previous</Link> : <span>Previous</span>}
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="h-11 md:h-8"
                asChild={page < pages}
                disabled={page >= pages}
              >
                {page < pages ? <Link href={href({ page: page + 1 })}>Next</Link> : <span>Next</span>}
              </Button>
            </div>
          )}
        </nav>
      )}

      <ImageUploadDialog
        open={uploadOpen}
        onOpenChange={setUploadOpen}
        purpose="content"
        onUploaded={refresh}
        existing={{
          label: "Show it",
          use: (image) => router.push(`/content/media?${new URLSearchParams({ q: image.fileName })}`),
        }}
      />
      {severalOpen && (
        <UploadSeveralDialog
          onClose={() => {
            setSeveralOpen(false);
            refresh();
          }}
          onFillAlt={() => {
            setSeveralOpen(false);
            setFillOpen(true);
          }}
        />
      )}
      {fillOpen && (
        <FillAltDialog
          onClose={() => {
            setFillOpen(false);
            refresh();
          }}
        />
      )}
      {showingUses && <ImageUsesDialog item={showingUses} onClose={() => setShowingUses(null)} />}
      {focusing && (
        <FocusDialog
          item={focusing}
          onClose={(saved) => {
            setFocusing(null);
            if (saved) refresh();
          }}
        />
      )}
      {replacing && (
        <ReplaceImageDialog
          item={replacing}
          onClose={(replaced) => {
            setReplacing(null);
            if (replaced) refresh();
          }}
        />
      )}
      {editing && (
        <AltDialog
          item={editing}
          onClose={(saved) => {
            setEditing(null);
            if (saved) refresh();
          }}
        />
      )}
    </div>
  );
}
