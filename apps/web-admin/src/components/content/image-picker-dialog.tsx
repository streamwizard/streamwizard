"use client";

import { useCallback, useEffect, useState } from "react";
import { Search, Upload } from "lucide-react";
import { toast } from "sonner";
import { needsAltText } from "@repo/cms";
import { Button, Input } from "@repo/ui";
import { listCmsMediaAction } from "@/actions/cms/media";
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@/components/shared/responsive-dialog";
import type { CmsUploadPurpose } from "@/lib/cms/media/media";
import type { CmsMediaItem } from "@/lib/cms/media/media-items";
import { CmsThumbnail } from "./cms-thumbnail";
import { ImageUploadDialog } from "./image-upload-dialog";
import { AltDialog } from "./media/alt-dialog";
import { useActionTransition } from "@/hooks/use-action-transition";

interface ImagePickerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  purpose: CmsUploadPurpose;
  defaultAlt?: string;
  onPick: (asset: CmsMediaItem) => void;
}

/** Choose an image from the media library, or upload a new one. */
export function ImagePickerDialog({ open, onOpenChange, purpose, defaultAlt, onPick }: ImagePickerDialogProps) {
  const [uploadOpen, setUploadOpen] = useState(false);
  /** The image they picked, when it has no alt text yet. */
  const [withoutAlt, setWithoutAlt] = useState<CmsMediaItem | null>(null);

  const pick = (asset: CmsMediaItem) => {
    // A post with it can't be published, and here it takes one line. An avatar is always next to a name.
    if (purpose === "content" && needsAltText(asset)) return setWithoutAlt(asset);
    onPick(asset);
    onOpenChange(false);
  };

  return (
    <>
      <ResponsiveDialog open={open} onOpenChange={onOpenChange}>
        <ResponsiveDialogContent className="sm:max-w-2xl">
          <ResponsiveDialogHeader>
            <ResponsiveDialogTitle>Choose an image</ResponsiveDialogTitle>
            <ResponsiveDialogDescription>
              Newest first. Upload one if it isn&apos;t here yet.
            </ResponsiveDialogDescription>
          </ResponsiveDialogHeader>
          {/* Mounted only while the dialog is open, so it always starts with everything. */}
          <ImageList onPick={pick} onUpload={() => setUploadOpen(true)} />
        </ResponsiveDialogContent>
      </ResponsiveDialog>

      <ImageUploadDialog
        open={uploadOpen}
        onOpenChange={setUploadOpen}
        purpose={purpose}
        defaultAlt={defaultAlt}
        onUploaded={pick}
      />
      {withoutAlt && (
        <AltDialog
          item={withoutAlt}
          description="This image has no alt text yet. Say what it shows, for people using a screen reader."
          onClose={(saved) => {
            setWithoutAlt(null);
            if (saved) pick(saved);
          }}
        />
      )}
    </>
  );
}

interface LoadedImages {
  /** What these images were searched with. */
  search: string;
  items: CmsMediaItem[];
  total: number;
  nextPage: number | null;
}

function ImageList({ onPick, onUpload }: { onPick: (asset: CmsMediaItem) => void; onUpload: () => void }) {
  const [typed, setTyped] = useState("");
  /** Null until the first images are in. */
  const [loaded, setLoaded] = useState<LoadedImages | null>(null);
  const [loading, start] = useActionTransition();

  const load = useCallback(
    (search: string, page: number) =>
      start(async () => {
        const { error, items, total, nextPage } = await listCmsMediaAction(page, search);
        if (error) return void toast.error(error);
        setLoaded((before) => {
          const kept = page > 1 && before ? before.items : [];
          // An image uploaded meanwhile moves the rest down, so a page can start with one that is already here.
          const known = new Set(kept.map((item) => item.id));
          return { search, items: [...kept, ...items.filter((item) => !known.has(item.id))], total, nextPage };
        });
      }),
    [start],
  );

  useEffect(() => load("", 1), [load]);

  return (
    <>
      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          load(typed.trim(), 1);
        }}
      >
        <Input
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
          placeholder="File name or alt text"
          aria-label="Search images"
          maxLength={200}
        />
        <Button type="submit" variant="secondary" disabled={loading}>
          <Search aria-hidden />
          Search
        </Button>
        <Button type="button" onClick={onUpload}>
          <Upload aria-hidden />
          Upload
        </Button>
      </form>

      {!loaded ? (
        <div className="flex flex-col items-center gap-3 py-8 text-sm text-muted-foreground">
          <p>{loading ? "Loading…" : "The images didn't load."}</p>
          {!loading && (
            <Button variant="outline" onClick={() => load(typed.trim(), 1)}>
              Try again
            </Button>
          )}
        </div>
      ) : loaded.items.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted-foreground">
          {loaded.search ? `No images match “${loaded.search}”.` : "No images yet."}
        </p>
      ) : (
        <div className="max-h-[60vh] space-y-3 overflow-y-auto">
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {loaded.items.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  onClick={() => onPick(item)}
                  className="group block w-full overflow-hidden rounded-md border text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <CmsThumbnail item={item} sizes="220px" />
                  <span className="block truncate px-2 py-1.5 text-xs text-muted-foreground group-hover:text-foreground">
                    {item.alt || item.fileName}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <div className="flex flex-col items-center gap-2 pb-1 text-sm text-muted-foreground">
            <p role="status" className="tabular-nums">
              {loaded.nextPage
                ? `${loaded.items.length} of ${loaded.total} images`
                : `${loaded.items.length} image${loaded.items.length === 1 ? "" : "s"}`}
            </p>
            {loaded.nextPage && (
              <Button variant="outline" disabled={loading} onClick={() => load(loaded.search, loaded.nextPage ?? 1)}>
                {loading ? "Loading…" : "Load more"}
              </Button>
            )}
          </div>
        </div>
      )}
    </>
  );
}
