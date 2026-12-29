"use client";

import { Button } from "@repo/ui";
import { onlyValuePath } from "@repo/workflows/variables/resolve";
import { CameraIcon, FilmIcon, ImageIcon, MusicIcon } from "lucide-react";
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
  /** Photos the steps before this one take: `path` is the value, `source` the step. */
  photos?: readonly { path: string; source: string }[];
  onChange(value: string): void;
};

/**
 * A picture, sound or video from the streamer's own media library (browse or
 * upload): no typed links, so a workflow only ever shows, plays or posts their
 * own files. A photo an earlier step takes can be picked too: it lands in their
 * media as well. The save checks the same (lib/workflows/persist.ts).
 */
export function MediaLinkField({ id, kind, value, photos = [], onChange }: MediaLinkFieldProps) {
  const [picking, setPicking] = useState(false);
  const photoPath = onlyValuePath(value);
  if (photoPath) {
    const source = photos.find((photo) => photo.path === photoPath)?.source;
    return (
      <div className="flex items-center gap-2">
        <p id={id} className="flex min-w-0 flex-1 items-center gap-2 rounded-md border px-3 py-1.5 text-sm">
          <CameraIcon className="h-4 w-4 shrink-0" />
          <span className="truncate">{source ? `The photo from "${source}"` : "A photo that isn't there anymore"}</span>
        </p>
        <Button type="button" variant="ghost" size="sm" className="text-muted-foreground shrink-0" onClick={() => onChange("")}>
          Clear
        </Button>
      </div>
    );
  }
  const fileName = fileNameOf(value);
  const { asset, title, Icon } = KINDS[kind];

  const picker = (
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
  if (value || photos.length === 0) return picker;
  return (
    <div className="space-y-2">
      {photos.map((photo) => (
        <Button key={photo.path} type="button" variant="outline" size="sm" className="w-full min-w-0 justify-start font-normal" onClick={() => onChange(`{{ ${photo.path} }}`)}>
          <CameraIcon className="h-4 w-4 shrink-0" />
          <span className="truncate">{`Use the photo from "${photo.source}"`}</span>
        </Button>
      ))}
      {picker}
    </div>
  );
}
