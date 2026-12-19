"use client";

import { useState } from "react";
import { ArrowLeft, ArrowRight, ImagePlus, X } from "lucide-react";
import { toast } from "sonner";
import { MAX_GALLERY_IMAGES, type ChallengeFields } from "@repo/cms";
import { Button, Label } from "@repo/ui";
import type { CmsMediaItem } from "@/lib/cms/media/media-items";
import { ImagePickerDialog } from "../image-picker-dialog";
import type { EditorImage } from "./content-editor";

type Gallery = ChallengeFields["gallery"];

interface ChallengeGalleryProps {
  gallery: Gallery;
  /** Every image the editor knows the URL of, by asset id. */
  images: Record<string, EditorImage>;
  defaultAlt: string;
  onChange: (update: (gallery: Gallery) => Gallery) => void;
  /** A picked or uploaded image, so the editor can show it. */
  onImage: (asset: CmsMediaItem) => void;
}

function moved(gallery: Gallery, from: number, to: number): Gallery {
  if (to < 0 || to >= gallery.length) return gallery;
  const next = [...gallery];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item!);
  return next;
}

/** Screenshots for the challenge page: pick or upload, put them in order, remove. */
export function ChallengeGallery({ gallery, images, defaultAlt, onChange, onImage }: ChallengeGalleryProps) {
  const [picking, setPicking] = useState(false);
  const full = gallery.length >= MAX_GALLERY_IMAGES;

  const add = (asset: CmsMediaItem) => {
    onImage(asset);
    if (gallery.some((item) => item.asset_id === asset.id)) return void toast.info("That image is already in the gallery.");
    onChange((current) => (current.length >= MAX_GALLERY_IMAGES ? current : [...current, { asset_id: asset.id }]));
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-3">
        <Label>Gallery</Label>
        <span className="text-xs text-muted-foreground tabular-nums">
          {gallery.length}/{MAX_GALLERY_IMAGES}
        </span>
      </div>
      {gallery.length > 0 && (
        <ol className="grid grid-cols-2 gap-3">
          {gallery.map((item, index) => {
            const image = images[item.asset_id];
            const n = index + 1;
            return (
              <li key={item.asset_id} className="space-y-1">
                {image ? (
                  // eslint-disable-next-line @next/next/no-img-element -- CDN image in an internal tool
                  <img src={image.url} alt={image.alt} className="aspect-video w-full rounded-md border bg-muted object-cover" />
                ) : (
                  <div className="flex aspect-video w-full items-center justify-center rounded-md border border-dashed text-xs text-muted-foreground">
                    Image {n}
                  </div>
                )}
                <div className="flex items-center justify-between">
                  <div className="flex">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="size-11 md:size-8"
                      aria-label={`Move image ${n} earlier`}
                      disabled={index === 0}
                      onClick={() => onChange((current) => moved(current, index, index - 1))}
                    >
                      <ArrowLeft />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="size-11 md:size-8"
                      aria-label={`Move image ${n} later`}
                      disabled={index === gallery.length - 1}
                      onClick={() => onChange((current) => moved(current, index, index + 1))}
                    >
                      <ArrowRight />
                    </Button>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="size-11 md:size-8"
                    aria-label={`Remove image ${n}`}
                    onClick={() => onChange((current) => current.filter((entry) => entry.asset_id !== item.asset_id))}
                  >
                    <X />
                  </Button>
                </div>
              </li>
            );
          })}
        </ol>
      )}
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="h-11 md:h-8"
        disabled={full}
        onClick={() => setPicking(true)}
      >
        <ImagePlus aria-hidden />
        Add image
      </Button>
      <p className="text-xs text-muted-foreground">
        Screenshots on the challenge page, in this order.{full ? " The gallery is full." : ""}
      </p>
      <ImagePickerDialog
        open={picking}
        onOpenChange={setPicking}
        purpose="content"
        defaultAlt={defaultAlt}
        onPick={add}
      />
    </div>
  );
}
