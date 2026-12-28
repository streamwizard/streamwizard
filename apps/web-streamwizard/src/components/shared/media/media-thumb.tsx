"use client";

import { FileJson, Music } from "lucide-react";
import { cn } from "@repo/ui";
import { uploadedFontRef } from "@repo/ui/overlay";
import { useGoogleFont } from "@/hooks/use-google-font";
import type { UserAsset } from "@/types/media";

function FontLetters({ url, className }: { url: string; className?: string }) {
  const ref = uploadedFontRef(url);
  useGoogleFont(ref ?? undefined);
  return (
    <span className={className} style={ref ? { fontFamily: `"${ref}", sans-serif` } : undefined}>
      Aa
    </span>
  );
}

/** What a file looks like, small: the picture, a frame of the video, letters in the font. The name next to it says the rest. */
export function MediaThumb({ asset, large = false, className }: { asset: UserAsset; large?: boolean; className?: string }) {
  const Icon = asset.kind === "audio" ? Music : FileJson;
  return (
    <span
      aria-hidden
      className={cn(
        "flex shrink-0 items-center justify-center overflow-hidden bg-muted text-muted-foreground",
        large ? "aspect-video w-full" : "size-10 rounded-md",
        className,
      )}
    >
      {asset.kind === "image" ? (
        // Plain <img>: files on our CDN don't need next/image here.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={asset.url} alt="" loading="lazy" draggable={false} className={cn("size-full", large ? "object-contain" : "object-cover")} />
      ) : asset.kind === "video" ? (
        // Without #t Safari shows nothing until it plays.
        <video src={`${asset.url}#t=0.1`} preload="metadata" muted playsInline className={cn("size-full", large ? "object-contain" : "object-cover")} />
      ) : asset.kind === "font" ? (
        <FontLetters url={asset.url} className={large ? "text-4xl" : "text-lg"} />
      ) : (
        <Icon className={large ? "size-8" : "size-5"} />
      )}
    </span>
  );
}
