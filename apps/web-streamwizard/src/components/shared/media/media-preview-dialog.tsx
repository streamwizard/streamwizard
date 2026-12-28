"use client";

import { Copy, Download, FileJson } from "lucide-react";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@repo/ui";
import { MediaPlayer } from "@/components/shared/media/media-player";
import type { UserAsset } from "@/types/media";
import { formatBytes } from "@/lib/format";
import { uploadedFontRef } from "@repo/ui/overlay";
import { useGoogleFont } from "@/hooks/use-google-font";

interface MediaPreviewDialogProps {
  asset: UserAsset | null;
  onOpenChange: (open: boolean) => void;
  onCopyUrl: (asset: UserAsset) => void;
  onDownload: (asset: UserAsset) => void;
}

function FontPreview({ url }: { url: string }) {
  const ref = uploadedFontRef(url);
  useGoogleFont(ref ?? undefined);
  return (
    <div
      className="rounded-md bg-muted px-6 py-8 text-center text-3xl leading-snug break-words"
      style={ref ? { fontFamily: `"${ref}", sans-serif` } : undefined}
    >
      toastcrumb just followed!
      <p className="mt-3 text-base">ABCDEFGHIJKLM abcdefghijklm 0123456789</p>
    </div>
  );
}

function Preview({ asset }: { asset: UserAsset }) {
  if (asset.kind === "image") {
    return (
      // Plain <img>, same as the list thumbnails: R2 CDN files skip next/image
      // eslint-disable-next-line @next/next/no-img-element
      <img src={asset.url} alt={asset.file_name} className="max-h-[60vh] w-full rounded-md object-contain bg-muted" />
    );
  }
  if (asset.kind === "video" || asset.kind === "audio") {
    return <MediaPlayer key={asset.url} kind={asset.kind} url={asset.url} />;
  }
  if (asset.kind === "font") {
    return <FontPreview url={asset.url} />;
  }
  return (
    <div className="flex flex-col items-center gap-2 rounded-md bg-muted py-10 text-center">
      <FileJson className="h-8 w-8 text-muted-foreground" />
      <p className="text-sm text-muted-foreground">No preview for animation files yet. Add it to an overlay to see it move.</p>
    </div>
  );
}

export function MediaPreviewDialog({ asset, onOpenChange, onCopyUrl, onDownload }: MediaPreviewDialogProps) {
  return (
    <Dialog open={asset !== null} onOpenChange={onOpenChange}>
      <DialogContent
        className="outline-none sm:max-w-2xl"
        onOpenAutoFocus={(event) => {
          // On the window itself: on its first button the tooltip opens too, over the player.
          event.preventDefault();
          (event.currentTarget as HTMLElement).focus();
        }}
      >
        {asset && (
          <>
            <DialogHeader className="min-w-0">
              <DialogTitle className="truncate pr-6" title={asset.file_name}>
                {asset.file_name}
              </DialogTitle>
              <DialogDescription>
                {formatBytes(asset.size_bytes)} · {asset.kind}
              </DialogDescription>
            </DialogHeader>
            <Preview asset={asset} />
            <DialogFooter>
              <Button variant="outline" className="h-11 md:h-9" onClick={() => onCopyUrl(asset)}>
                <Copy />
                Copy URL
              </Button>
              <Button variant="outline" className="h-11 md:h-9" onClick={() => onDownload(asset)}>
                <Download />
                Download
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
