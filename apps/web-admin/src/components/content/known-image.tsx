"use client";

import { useEffect, useState } from "react";
import { needsAltText } from "@repo/cms";
import { Alert, AlertDescription, AlertTitle, Button } from "@repo/ui";
import { findCmsImageAction } from "@/actions/cms/media";
import type { CmsMediaItem } from "@/lib/cms/media/media-items";
import { untilStalled } from "@/lib/stall-guard";
import { CmsThumbnail } from "./cms-thumbnail";
import { fingerprintOf } from "./fingerprint";

// "This image is already in the library", for the upload dialog.

/** A check that takes longer than this is given up: it must never hold up an upload. */
const PATIENCE_MS = 5_000;

async function findImage(file: File): Promise<CmsMediaItem | null> {
  try {
    const find = async () => {
      const fingerprint = await fingerprintOf(file);
      return fingerprint ? (await findCmsImageAction({ fingerprint })).asset : null;
    };
    return await untilStalled(find, { ms: PATIENCE_MS, signal: new AbortController().signal });
  } catch {
    return null;
  }
}

/** Looks a picked file up in the library, once when it is picked and again with `check`, right before its upload. */
export function useKnownImage(file: File | null) {
  const [found, setFound] = useState<{ file: File; image: CmsMediaItem } | null>(null);
  /** The file they want to upload again all the same. */
  const [accepted, setAccepted] = useState<File | null>(null);

  useEffect(() => {
    if (file) void findImage(file).then((image) => image && setFound({ file, image }));
  }, [file]);

  /** Whether the file is known by now, for instance because a colleague just uploaded it. */
  const check = async (picked: File) => {
    const image = picked === accepted ? null : await findImage(picked);
    if (image) setFound({ file: picked, image });
    return image !== null;
  };

  return {
    known: found && found.file === file && accepted !== file ? found.image : null,
    check,
    accept: () => setAccepted(file),
  };
}

interface KnownImageProps {
  image: CmsMediaItem;
  /** What taking the existing image is called here. */
  useLabel: string;
  onUse: () => void;
  onUploadAnyway: () => void;
}

export function KnownImage({ image, useLabel, onUse, onUploadAnyway }: KnownImageProps) {
  return (
    <Alert>
      <AlertTitle>This image is already in the library.</AlertTitle>
      <AlertDescription className="space-y-3">
        <div className="flex gap-3">
          <div className="w-24 shrink-0 overflow-hidden rounded-md border">
            <CmsThumbnail item={image} sizes="96px" />
          </div>
          <p>
            {image.decorative
              ? "It has no alt text there: it's marked as decorative. Check that this is right here too."
              : needsAltText(image)
                ? "It still needs alt text."
                : `Its alt text is “${image.alt}”. Check that it fits here too.`}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" className="h-11 md:h-8" onClick={onUse}>
            {useLabel}
          </Button>
          <Button type="button" size="sm" variant="outline" className="h-11 md:h-8" onClick={onUploadAnyway}>
            Upload anyway
          </Button>
        </div>
      </AlertDescription>
    </Alert>
  );
}
