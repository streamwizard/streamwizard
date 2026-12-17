"use client";

import { Button, Input } from "@repo/ui";
import { ImageIcon } from "lucide-react";
import { useState } from "react";
import { AssetPickerDialog } from "@/components/shared/media/asset-picker-dialog";
import { singleValuePath } from "./template-segments";
import { TemplateField } from "./template-field";

type ImageLinkFieldProps = {
  id: string;
  value: string;
  placeholder?: string;
  /** Takes values (@) as well, like the Discord embed's pictures. */
  template?: boolean;
  onChange(value: string): void;
};

/**
 * A picture's https link: typed, picked from the streamer's media library
 * (uploads included), or, where values are allowed, a value. A small preview
 * shows a picked or typed link.
 */
export function ImageLinkField({ id, value, placeholder = "https://…", template = false, onChange }: ImageLinkFieldProps) {
  const [picking, setPicking] = useState(false);
  // A value ("{{ … }}") has no picture until the run, so only a real link gets a preview.
  const preview = /^https:\/\/\S+$/.test(value) && singleValuePath(value) === null ? value : null;

  return (
    <div className="space-y-2">
      {template ? (
        <TemplateField id={id} value={value} placeholder={placeholder} onChange={onChange} />
      ) : (
        <Input id={id} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
      )}
      <div className="flex items-center gap-2">
        {preview && (
          // A streamer's own picture from their CDN or a link they typed; next/image would need every host allowed.
          // biome-ignore lint/performance/noImgElement: see above.
          <img src={preview} alt="" className="bg-muted h-8 w-8 shrink-0 rounded object-cover" />
        )}
        <Button type="button" variant="outline" size="sm" onClick={() => setPicking(true)}>
          <ImageIcon className="h-4 w-4" /> My media
        </Button>
        {value && (
          <Button type="button" variant="ghost" size="sm" className="text-muted-foreground" onClick={() => onChange("")}>
            Clear
          </Button>
        )}
      </div>
      <AssetPickerDialog open={picking} onOpenChange={setPicking} kindFilter={["image"]} title="Pick a picture" onSelect={(asset) => onChange(asset.url)} />
    </div>
  );
}
