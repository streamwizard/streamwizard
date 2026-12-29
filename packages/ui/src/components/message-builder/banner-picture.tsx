"use client";

import { Suspense, lazy } from "react";
import { bannerSize, type BannerWords as Words } from "@repo/discord-message";
import { cn } from "../../lib/utils";
import { pictureUrl } from "./picture-list";
import type { PictureChoice } from "./types";

const BannerWords = lazy(() => import("./banner-lettering").then((module) => ({ default: module.BannerWords })));

interface BannerPictureProps {
  imageUrl: string | undefined;
  words: Words | null;
  pictures?: readonly PictureChoice[];
  className?: string;
  /** What lies on top: tools, a text box. */
  children?: React.ReactNode;
}

/** A banner as Discord shows it: the picture, and what the bot draws on it. */
export function BannerPicture({ imageUrl, words, pictures, className, children }: BannerPictureProps) {
  const { width, height } = bannerSize(words?.tall);
  const portraitUrl = pictureUrl(words?.portrait, pictures);
  return (
    <div className={cn("relative w-full overflow-hidden bg-[#1e1f22]", className)} style={{ aspectRatio: `${width} / ${height}` }}>
      {imageUrl && (
        // eslint-disable-next-line @next/next/no-img-element -- theme art or a CDN upload, shown as Discord would
        <img src={imageUrl} alt="" loading="lazy" draggable={false} className="absolute inset-0 size-full object-cover" />
      )}
      {words && (
        <Suspense fallback={null}>
          <BannerWords words={words} portraitUrl={portraitUrl} />
        </Suspense>
      )}
      {children}
    </div>
  );
}
