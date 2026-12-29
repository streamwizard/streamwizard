"use client";

import { type BannerElement, isMovingBanner } from "@repo/discord-message";
import { prepareBanner } from "../prepare-picture";
import { usePictureUpload } from "../use-picture-upload";
import type { PickImage } from "../types";

export type BannerPatch = Partial<Pick<BannerElement, "text" | "subtitle" | "image" | "drawText" | "picture" | "frame" | "layout" | "style" | "backdrop" | "tall">>;

interface BannerUploadOptions {
  banner: BannerElement;
  themeId: string;
  onChange: (patch: BannerPatch) => void;
  onUploadImage?: (file: File) => Promise<string>;
  onPickImage?: PickImage;
}

/** Puts a picture of their own on a banner, cut to its shape. */
export function useBannerUpload({ banner, themeId, onChange, onUploadImage, onPickImage }: BannerUploadOptions) {
  return usePictureUpload({
    store: onUploadImage,
    pick: onPickImage,
    prepare: (file) => prepareBanner(file, banner.tall && !isMovingBanner(banner, { themeId })),
    // Colours would hide it.
    onStored: (url) => onChange({ image: { url }, backdrop: banner.backdrop && { ...banner.backdrop, colors: undefined } }),
  });
}
