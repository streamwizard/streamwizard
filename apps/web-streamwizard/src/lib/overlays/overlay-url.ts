import { env } from "@/lib/env";

/** The Browser source URL OBS loads for an overlay. */
export function overlayUrl(slug: string): string {
  return `${env.NEXT_PUBLIC_OVERLAY_URL}/${slug}`;
}
