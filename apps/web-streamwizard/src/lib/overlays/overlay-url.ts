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
  // encodeURIComponent, not URLSearchParams: OBS doesn't turn "+" back into a
  // space, so the source would be named "Starting+soon".
  const params = [
    `layer-name=${encodeURIComponent(overlay.name)}`,
    `layer-width=${overlay.width}`,
    `layer-height=${overlay.height}`,
  ];
  return `${overlayUrl(overlay.slug)}?${params.join("&")}`;
}
