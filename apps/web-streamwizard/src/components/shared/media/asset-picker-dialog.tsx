"use client";

import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@repo/ui";
import { toast } from "sonner";
import { listAssets } from "@/actions/media/assets";
import type { AssetListing, UserAsset } from "@/types/media";
import type { AssetKind } from "@/lib/media/asset-mime";
import { MediaLibrary } from "./media-library";

interface AssetPickerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelect: (asset: UserAsset) => void;
  kindFilter?: AssetKind[];
  title?: string;
}

// Media-library picker: browse (or upload) an asset and hand its CDN URL back.
// Used by the widget editor and overlay inspector for image/audio/video fields.
export function AssetPickerDialog({ open, onOpenChange, onSelect, kindFilter, title }: AssetPickerDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[80vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{title ?? "Pick a file"}</DialogTitle>
          <DialogDescription className="sr-only">Choose one of your files, or upload a new one.</DialogDescription>
        </DialogHeader>
        <AssetPickerBody
          kindFilter={kindFilter}
          onSelect={(asset) => {
            onSelect(asset);
            onOpenChange(false);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

// Mounts with the dialog content, so the listing is loaded again on every
// open. A copy kept across opens goes stale: it misses files uploaded during
// an earlier open, in another picker, or on the Media page.
function AssetPickerBody({ onSelect, kindFilter }: Pick<AssetPickerDialogProps, "onSelect" | "kindFilter">) {
  const [listing, setListing] = useState<AssetListing | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void listAssets().then(({ data, error }) => {
      if (cancelled) return;
      if (error) toast.error(error);
      setListing(data);
      setLoaded(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  if (!loaded) return <p className="text-sm text-muted-foreground py-6 text-center">Loading your files…</p>;
  return <MediaLibrary initialListing={listing} kindFilter={kindFilter} onSelect={onSelect} />;
}
