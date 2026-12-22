"use client";

import { useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { fitsShareCard, needsAltText } from "@repo/cms";
import { MIDDLE, objectPosition } from "@repo/cms/focus-point";
import { Button, Input, Progress } from "@repo/ui";
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@/components/shared/responsive-dialog";
import { useFilePreview } from "@/hooks/use-file-preview";
import { CMS_IMAGE_TYPES } from "@/lib/cms/media/media";
import type { CmsMediaItem } from "@/lib/cms/media/media-items";
import { usageLabel, type ImageUse } from "@/lib/cms/media/usage";
import { CmsThumbnail } from "./cms-thumbnail";
import { FormField } from "./form-field";
import { uploadFromDialog } from "./upload-from-dialog";

interface ReplaceImageDialogProps {
  item: CmsMediaItem & { uses: readonly ImageUse[] };
  onClose: (replaced: boolean) => void;
}

/** Give an image another file, in every post that has it. */
export function ReplaceImageDialog({ item, onClose }: ReplaceImageDialogProps) {
  const uid = useId();
  const [file, setFile] = useState<File | null>(null);
  const preview = useFilePreview(file);
  const [progress, setProgress] = useState<number | null>(null);
  const uploading = progress !== null;
  const losesShareCard = file !== null && !fitsShareCard(file.type) && item.uses.some((use) => use.shared);

  /** The upload that is running. Closing the dialog stops it. */
  const running = useRef<AbortController | null>(null);
  useEffect(() => () => running.current?.abort(), []);

  const replace = async () => {
    if (!file) return;
    setProgress(0);
    const { signal } = (running.current = new AbortController());
    const result = await uploadFromDialog(file, {
      // Of the upload only: the image keeps its own.
      alt: "",
      decorative: true,
      purpose: "content",
      replaces: item.id,
      signal,
      onProgress: setProgress,
    });
    if (signal.aborted) return;
    setProgress(null);
    if (!result) return;
    if (result.error) return void toast.error(result.error);
    const moved = result.asset && objectPosition(result.asset.focus) !== objectPosition(item.focus);
    toast.success(moved ? "Replaced. The focus point is back in the middle." : "Replaced.");
    onClose(true);
  };

  return (
    <ResponsiveDialog open onOpenChange={(open) => !open && onClose(false)}>
      <ResponsiveDialogContent className="sm:max-w-lg">
        <ResponsiveDialogHeader>
          <ResponsiveDialogTitle>Replace {item.fileName}</ResponsiveDialogTitle>
          <ResponsiveDialogDescription>
            This changes the image in every post, including old versions. {usageLabel(item.uses)}.
          </ResponsiveDialogDescription>
        </ResponsiveDialogHeader>

        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 text-xs text-muted-foreground">
            <figure className="space-y-1">
              <div className="overflow-hidden rounded-md border">
                <CmsThumbnail item={item} sizes="240px" />
              </div>
              <figcaption>Now</figcaption>
            </figure>
            <figure className="space-y-1">
              <div className="overflow-hidden rounded-md border">
                {preview ? (
                  // eslint-disable-next-line @next/next/no-img-element -- a local preview, nothing to optimise
                  <img src={preview} alt="" className="aspect-video w-full bg-muted object-contain" />
                ) : (
                  <div className="aspect-video w-full bg-muted" />
                )}
              </div>
              <figcaption>New</figcaption>
            </figure>
          </div>

          <FormField label="New file" htmlFor={`${uid}-file`} hint="JPG, PNG, WebP, AVIF or GIF, up to 8 MB.">
            <Input
              id={`${uid}-file`}
              type="file"
              accept={Object.keys(CMS_IMAGE_TYPES).join(",")}
              disabled={uploading}
              onChange={(event) => setFile(event.target.files?.[0] ?? null)}
            />
          </FormField>

          {losesShareCard && (
            <p role="status" className="text-sm">
              This is a share image. Links can only show a PNG or JPG, so with this file they get the standard card.
            </p>
          )}

          <ul className="list-disc space-y-1 pl-4 text-sm text-muted-foreground">
            <li>
              {item.decorative
                ? "It stays marked as decorative."
                : needsAltText(item)
                  ? "It still needs alt text."
                  : `The alt text stays: “${item.alt}”. An image in a text has its own, and that stays too.`}{" "}
              {!needsAltText(item) && "Does the new file show something else? Change the alt text as well."}
            </li>
            {objectPosition(item.focus) !== objectPosition(MIDDLE) && (
              <li>
                The focus point stays if the new file has the same shape. If not, it goes back to the middle, and you can
                set it again.
              </li>
            )}
            <li>The old file stays at its own address for 30 days, for pages and shared links that still ask for it.</li>
          </ul>

          {uploading && <Progress value={progress} aria-label="Upload progress" />}
        </div>

        <ResponsiveDialogFooter>
          <Button variant="ghost" onClick={() => onClose(false)}>
            Cancel
          </Button>
          <Button onClick={replace} disabled={!file || uploading}>
            {uploading ? `Uploading ${progress}%` : "Replace everywhere"}
          </Button>
        </ResponsiveDialogFooter>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}
