"use client";

import { useEffect, useState } from "react";
import { Button, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, Skeleton } from "@repo/ui";
import { listAssets } from "@/actions/media/assets";
import { AssetPicker, type AssetPickerOptions } from "@/components/shared/media/asset-picker";
import { useReturnFocus } from "@/hooks/media/use-return-focus";
import { requestOrFail } from "@/lib/actions/guard-request";
import type { AssetListing, MediaResult } from "@/types/media";

interface AssetPickerDialogProps extends AssetPickerOptions {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title?: string;
}

/**
 * The one window to pick a file from the media library or upload a new one.
 * Every field that needs a picture, sound, video or font opens this one.
 */
export function AssetPickerDialog({ open, onOpenChange, title, onSelect, ...options }: AssetPickerDialogProps) {
  const { remember, giveBack } = useReturnFocus();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="h-[85svh] grid-rows-[auto_minmax(0,1fr)] sm:max-w-3xl lg:max-w-5xl"
        onOpenAutoFocus={remember}
        onCloseAutoFocus={giveBack}
        onEscapeKeyDown={(event) => {
          if (event.target instanceof Element && event.target.closest("[data-own-escape]")) event.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle>{title ?? "Pick a file"}</DialogTitle>
          <DialogDescription className="sr-only">Choose one of your files, or upload a new one.</DialogDescription>
        </DialogHeader>
        <AssetPickerBody
          {...options}
          onSelect={(asset) => {
            onSelect(asset);
            onOpenChange(false);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

const failed = (error: string): MediaResult => ({ data: null, error });

// Mounts with the dialog content, so the listing is loaded again on every
// open. A copy kept across opens goes stale: it misses files uploaded during
// an earlier open, in another picker, or on the Media page.
function AssetPickerBody(options: AssetPickerOptions) {
  const [listing, setListing] = useState<AssetListing | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    void requestOrFail(listAssets, failed).then(({ data }) => {
      if (cancelled) return;
      setListing(data);
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  if (loading) return <PickerSkeleton />;
  if (!listing) {
    return (
      <div role="alert" className="flex flex-col items-start gap-4 text-sm">
        <p>Couldn&apos;t load your media. Your files are still there.</p>
        <Button
          variant="outline"
          className="h-11 md:h-9"
          onClick={() => {
            setLoading(true);
            setAttempt((n) => n + 1);
          }}
        >
          Try again
        </Button>
      </div>
    );
  }
  return <AssetPicker {...options} listing={listing} onListing={setListing} />;
}

function PickerSkeleton() {
  return (
    <div className="space-y-4" aria-busy aria-label="Loading your files">
      <Skeleton className="h-11 w-full md:h-9" />
      {Array.from({ length: 5 }, (_, i) => (
        <Skeleton key={i} className="h-14 w-full" />
      ))}
    </div>
  );
}
