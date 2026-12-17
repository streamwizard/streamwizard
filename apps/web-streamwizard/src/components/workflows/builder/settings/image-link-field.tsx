"use client";

import { Button } from "@repo/ui";
import { ImageIcon } from "lucide-react";
import { useState } from "react";
import { AssetPickerDialog } from "@/components/shared/media/asset-picker-dialog";

type ImageLinkFieldProps = {
  id: string;
  value: string;
  onChange(value: string): void;
};

/**
 * A picture from the streamer's own media library (browse or upload): no
 * typed links, so a workflow only ever shows or posts their own files. The
 * save checks the same (lib/workflows/persist.ts).
 */
export function ImageLinkField({ id, value, onChange }: ImageLinkFieldProps) {
  const [picking, setPicking] = useState(false);
  const fileName = value ? decodeURIComponent(value.split("/").pop() ?? "") : "";

  return (
    <div className="flex items-center gap-2">
      {value && (
        // The streamer's own file on the media CDN.
        // biome-ignore lint/performance/noImgElement: next/image would need the CDN host allowed for a 32px preview.
        <img src={value} alt="" className="bg-muted h-8 w-8 shrink-0 rounded object-cover" />
      )}
      <Button id={id} type="button" variant="outline" size="sm" className="min-w-0 flex-1 justify-start font-normal" onClick={() => setPicking(true)}>
        <ImageIcon className="h-4 w-4 shrink-0" />
        <span className="truncate">{fileName || "Pick from my media"}</span>
      </Button>
      {value && (
        <Button type="button" variant="ghost" size="sm" className="text-muted-foreground shrink-0" onClick={() => onChange("")}>
          Clear
        </Button>
      )}
      <AssetPickerDialog open={picking} onOpenChange={setPicking} kindFilter={["image"]} title="Pick a picture" onSelect={(asset) => onChange(asset.url)} />
    </div>
  );
}
