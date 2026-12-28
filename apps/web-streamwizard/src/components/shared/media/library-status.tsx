"use client";

import { Progress, Spinner } from "@repo/ui";
import type { UploadProgress } from "@/hooks/media/use-media-uploads";
import { formatBytes } from "@/lib/format";
import type { AssetListing } from "@/types/media";

/** How much room is used. A number that couldn't be read is a dash, never 0. */
export function StorageUse({ listing: { used_bytes: used, quota_bytes: quota } }: { listing: AssetListing }) {
  return (
    <div className="flex items-center gap-2 text-xs text-muted-foreground tabular-nums">
      {used !== null && <Progress aria-label="Storage used" value={quota > 0 ? Math.min(100, (used / quota) * 100) : 0} className="h-1.5 w-24" />}
      <span>
        {used === null ? "—" : formatBytes(used)} of {formatBytes(quota)} used
      </span>
    </div>
  );
}

/** The upload that is running, on one line. */
export function UploadLine({ progress }: { progress: UploadProgress }) {
  return (
    <div role="status" className="space-y-2 rounded-lg bg-muted px-4 py-3 text-sm">
      <div className="flex items-center gap-2">
        <Spinner aria-hidden />
        <span className="shrink-0 font-medium tabular-nums">
          {progress.total > 1 ? `Uploading ${progress.at} of ${progress.total}` : "Uploading"}
        </span>
        <span className="min-w-0 truncate text-muted-foreground">{progress.name}</span>
      </div>
      <Progress aria-label="Upload" value={progress.percent} className="h-1" />
    </div>
  );
}

/** What can go in, and the one rule about fonts. */
export function UploadRules({ fonts = true }: { fonts?: boolean }) {
  return (
    <p className="max-w-3xl text-sm text-muted-foreground">
      Images, sounds, videos, Lottie animations and fonts (.woff2, .woff), up to 10MB each.
      {fonts && " Only upload fonts you have the right to use on stream."}
    </p>
  );
}
