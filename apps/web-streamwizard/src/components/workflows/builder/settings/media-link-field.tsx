"use client";

import { Button } from "@repo/ui";
import { FilmIcon, ImageIcon, MusicIcon } from "lucide-react";
import { useState } from "react";
import { AssetPickerDialog } from "@/components/shared/media/asset-picker-dialog";
import { SoundPreviewButton } from "@/components/shared/media/sound-preview-button";
import { fileNameOf } from "@/lib/media/file-name";

const KINDS = {
  image: { asset: "image", title: "Pick a picture", Icon: ImageIcon },
  sound: { asset: "audio", title: "Pick a sound", Icon: MusicIcon },
  video: { asset: "video", title: "Pick a video", Icon: FilmIcon },
} as const;

type MediaLinkFieldProps = {
  id: string;
  kind: keyof typeof KINDS;
  value: string;
  onChange(value: string): void;
};

/**
 * A picture, sound or video from the streamer's own media library (browse or
 * upload): no typed links, so a workflow only ever shows, plays or posts their
 * own files. The save checks the same (lib/workflows/persist.ts).
 */
export function MediaLinkField({ id, kind, value, onChange }: MediaLinkFieldProps) {
  const [picking, setPicking] = useState(false);
  const fileName = fileNameOf(value);
  const { asset, title, Icon } = KINDS[kind];

  return (
    <div className="flex items-center gap-2">
      {value && kind === "image" && (
        // The streamer's own file on the media CDN.
        // biome-ignore lint/performance/noImgElement: next/image would need the CDN host allowed for a 32px preview.
        <img src={value} alt="" className="bg-muted h-8 w-8 shrink-0 rounded object-cover" />
      )}
      {value && kind === "video" && <video src={value} muted playsInline preload="metadata" className="bg-muted h-8 w-8 shrink-0 rounded object-cover" />}
      {value && kind === "sound" && <SoundPreviewButton url={value} className="size-8" />}
      <Button id={id} type="button" variant="outline" size="sm" className="min-w-0 flex-1 justify-start font-normal" onClick={() => setPicking(true)}>
        <Icon className="h-4 w-4 shrink-0" />
        <span className="truncate">{fileName || "Pick from my media"}</span>
      </Button>
      {value && (
        <Button type="button" variant="ghost" size="sm" className="text-muted-foreground shrink-0" onClick={() => onChange("")}>
          Clear
        </Button>
      )}
      <AssetPickerDialog open={picking} onOpenChange={setPicking} kindFilter={[asset]} title={title} onSelect={(picked) => onChange(picked.url)} />
    </div>
  );
}
