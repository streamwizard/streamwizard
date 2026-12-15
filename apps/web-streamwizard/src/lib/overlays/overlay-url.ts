import { env } from "@/lib/env";

/** The Browser source URL OBS loads for an overlay. */
export function overlayUrl(slug: string): string {
  return `${env.NEXT_PUBLIC_OVERLAY_URL}/${slug}`;
}

/**
 * The same URL with OBS's drag-and-drop hints: dropping a link like this onto
 * OBS (v25 or newer) creates a Browser source with this name and size, so the
 * streamer skips the dialog. OBS keeps the hints in the source's URL; the
 * overlay page ignores them.
 */
export function obsDragUrl(overlay: { slug: string; name: string; width: number; height: number }): string {
  const params = new URLSearchParams({
    "layer-name": overlay.name,
    "layer-width": String(overlay.width),
    "layer-height": String(overlay.height),
  });
  return `${overlayUrl(overlay.slug)}?${params.toString()}`;
}
