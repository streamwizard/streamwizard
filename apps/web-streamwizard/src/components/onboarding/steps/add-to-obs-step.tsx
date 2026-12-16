"use client";

import { Check, Copy, GripVertical } from "lucide-react";
import { toast } from "sonner";
import { Button, Input, LoadingSpinner } from "@repo/ui";
import { trackAction } from "@/lib/tracking/track-action";
import { obsDragUrl, overlayUrl } from "@/lib/overlays/overlay-url";
import type { ObsCheckState } from "@/hooks/onboarding/use-overlay-obs-check";

type AddToObsStepProps = {
  overlay: { id: string; slug: string; name: string; width: number; height: number };
  obsState: ObsCheckState;
  onRetry: () => void;
};

// Step three: the overlay goes into OBS, and the step watches for it. The
// fast way is dragging the link straight onto OBS, which makes the Browser
// source with the right name and size; copy and paste is there for anyone
// whose OBS runs on another PC or as administrator (Windows blocks the drop
// then, and many streamers run it that way for game capture), so it stays in
// view rather than folded away.
// The tick comes from the overlay page itself reporting that it loaded inside
// OBS, so "it works" here means it really is running there.
export function AddToObsStep({ overlay, obsState, onRetry }: AddToObsStepProps) {
  const url = overlayUrl(overlay.slug);
  const dragUrl = obsDragUrl(overlay);

  function copy() {
    void navigator.clipboard.writeText(url);
    trackAction("overlay_url_copied", { overlay_id: overlay.id, location: "onboarding" });
    toast.success("Link copied. Over to OBS.");
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <h2 data-record="true" className="text-xl font-semibold">Now put it in OBS.</h2>
        <p data-record="true" className="text-sm text-muted-foreground">Open OBS next to this window. Takes a few seconds.</p>
      </div>

      {/* ph-no-capture: the link holds the overlay's private URL and its name.
          Replays mask text and inputs but record attributes as they are, and
          autocapture would send the href with a click. This keeps the whole
          element out of both. */}
      <a
        href={dragUrl}
        draggable
        onClick={(e) => e.preventDefault()}
        onDragStart={(e) => {
          e.dataTransfer.setData("text/uri-list", dragUrl);
          e.dataTransfer.setData("text/plain", dragUrl);
        }}
        className="ph-no-capture flex cursor-grab items-center gap-3 rounded-xl border border-dashed border-primary/50 bg-primary/10 px-4 py-3 active:cursor-grabbing"
      >
        <GripVertical className="h-5 w-5 shrink-0 text-primary" />
        <span className="flex flex-col">
          <span className="text-sm font-medium">Drag this into OBS</span>
          <span className="text-xs text-muted-foreground">
            Drop it on the OBS preview. Won&apos;t drop? OBS is probably running as administrator, so copy the
            link below instead.
          </span>
        </span>
      </a>

      <div className="flex flex-col gap-3 text-sm text-muted-foreground">
        <p data-record="true" className="font-medium text-foreground">Or copy the link</p>
        <div className="flex flex-col gap-3">
          <div className="flex gap-2">
            <Input readOnly value={url} aria-label="Overlay link" className="text-sm" onFocus={(e) => e.target.select()} />
            <Button data-record="true" variant="outline" className="shrink-0" onClick={copy}>
              <Copy className="mr-2 h-4 w-4" />
              Copy
            </Button>
          </div>
          <ol className="list-inside list-decimal space-y-1.5">
            <li data-record="true">In OBS, under Sources, click + and pick Browser.</li>
            <li data-record="true">Paste the link into URL.</li>
            <li data-record="true">
              Set width to {overlay.width} and height to {overlay.height}, then click OK.
            </li>
          </ol>
        </div>
      </div>

      <ObsStatus state={obsState} onRetry={onRetry} />
    </div>
  );
}

function ObsStatus({ state, onRetry }: { state: ObsCheckState; onRetry: () => void }) {
  if (state === "loaded") {
    return (
      <div data-record="true" className="flex items-center gap-2 rounded-xl border border-green-500/30 bg-green-500/10 px-3 py-2 text-sm text-green-400">
        <Check className="h-4 w-4 shrink-0" />
        It&apos;s live in OBS. That was the hard part.
      </div>
    );
  }
  if (state === "gave-up") {
    return (
      <div className="flex flex-col gap-2 rounded-xl border border-white/[0.08] bg-white/[0.02] px-3 py-2 text-sm text-muted-foreground sm:flex-row sm:items-center">
        <p data-record="true" className="flex-1">
          Not seeing it yet. Check the link in the Browser source, or skip it for now: the dashboard keeps the
          link and ticks it off when OBS loads it.
        </p>
        <Button data-record="true" size="sm" variant="outline" className="shrink-0" onClick={onRetry}>
          Check again
        </Button>
      </div>
    );
  }
  return (
    <div className="flex items-center gap-2 rounded-xl border border-white/[0.08] bg-white/[0.02] px-3 py-2 text-sm text-muted-foreground">
      <span className="h-4 w-4 shrink-0">
        <LoadingSpinner />
      </span>
      Waiting for OBS to load it...
    </div>
  );
}
