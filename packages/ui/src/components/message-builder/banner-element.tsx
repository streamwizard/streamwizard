"use client";

import { Suspense, lazy, useMemo, useState } from "react";
import { Loader2 } from "lucide-react";
import { type BannerElement as Banner, isMovingBanner, type VariableDefinition } from "@repo/discord-message";
import { cn } from "../../lib/utils";
import { type BannerPatch, useBannerUpload } from "./banner/use-banner-upload";
import { BannerPicture } from "./banner-picture";
import { previewWords } from "./banner-preview";
import { EDIT_ONLY } from "./element-shell";
import type { PictureChoice } from "./types";

const MissingLetters = lazy(() => import("./banner-lettering").then((module) => ({ default: module.MissingLetters })));

export interface BannerEditing {
  /** Opens its panel, with the cursor in the text. */
  onEdit: () => void;
  /** The panel, for where there is no room next to the message. */
  panel: React.ReactNode;
}

interface BannerElementProps {
  banner: Banner;
  themeId: string;
  /** The banner's own upload, else the theme's image. */
  imageUrl: string | undefined;
  variables: VariableDefinition[];
  pictures: readonly PictureChoice[];
  disabled?: boolean;
  onChange: (patch: BannerPatch) => void;
  editing: BannerEditing;
  onUploadImage?: (file: File) => Promise<string>;
}

/** A banner as Discord shows it. Clicking it opens its panel, and a picture can be dropped on it. */
export function BannerElement({ banner, themeId, imageUrl, variables, pictures, disabled, onChange, editing, onUploadImage }: BannerElementProps) {
  const [dropping, setDropping] = useState(false);
  const moves = isMovingBanner(banner, { themeId });
  const { upload, uploading, error } = useBannerUpload({ banner, themeId, onChange, onUploadImage });
  const canUpload = Boolean(onUploadImage) && !disabled && !uploading;
  const words = useMemo(() => previewWords(banner, themeId, variables), [banner, themeId, variables]);

  const holdsFile = (e: React.DragEvent) => canUpload && e.dataTransfer.types.includes("Files");

  return (
    <div className="max-w-[545px]">
      <div
        className="relative rounded-lg"
        onDragOver={(e) => {
          if (!holdsFile(e)) return;
          e.preventDefault();
          setDropping(true);
        }}
        onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setDropping(false)}
        onDrop={(e) => {
          if (!holdsFile(e)) return;
          e.preventDefault();
          setDropping(false);
          void upload(e.dataTransfer.files[0]);
        }}
      >
        <BannerPicture imageUrl={banner.backdrop?.colors ? undefined : imageUrl} words={words} pictures={pictures} className="rounded-lg">
          {/* The whole banner opens its panel. */}
          <button
            type="button"
            aria-label="Edit banner"
            disabled={disabled || uploading}
            onClick={editing.onEdit}
            className="absolute inset-0 cursor-pointer rounded-lg -outline-offset-2 focus-visible:outline-2 focus-visible:outline-white disabled:cursor-default"
          >
            {!words?.text && !banner.image && !banner.text && !moves && (
              <span className={cn("rounded-md bg-black/55 px-3 py-1.5 text-sm font-medium text-white", EDIT_ONLY)}>Click to write on it</span>
            )}
          </button>

          {dropping && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-lg border-2 border-dashed border-white bg-black/65 text-sm font-medium text-white">
              Drop it to use this picture
            </div>
          )}
          {uploading && (
            <div className="absolute inset-0 flex items-center justify-center bg-black/55 text-white" role="status">
              <Loader2 className="size-5 animate-spin" />
              <span className="sr-only">Uploading</span>
            </div>
          )}
        </BannerPicture>
      </div>
      {error && (
        <p className="mt-1.5 text-xs text-[#ffb3b5]" role="alert">
          {error}
        </p>
      )}
      {moves && ((banner.drawText && banner.text) || banner.picture) && (
        <p className="mt-1.5 text-xs text-[#949ba4]">This picture moves, so Discord shows it with nothing on it. Pick a still one to write on it.</p>
      )}
      {words && (
        <p className="mt-1.5 text-xs text-[#949ba4] empty:hidden">
          <Suspense fallback={null}>
            <MissingLetters {...words} />
          </Suspense>
        </p>
      )}
      {editing.panel}
    </div>
  );
}
