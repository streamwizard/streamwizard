import { focusPointOf, type FocusPoint } from "@repo/cms/focus-point";
import type { CmsAsset } from "@repo/supabase/queries/cms/assets";
import { cmsAssetFileName } from "@/lib/cms/media/media";
import { cmsAssetUrl } from "@/lib/cms/media/storage";

// Server-only: the media library's view of a cms_assets row.

export interface CmsMediaItem {
  id: string;
  url: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  alt: string;
  decorative: boolean;
  /** What stays in view where the image is cropped. */
  focus: FocusPoint;
  createdAt: string;
}

type AssetRow = Omit<CmsAsset, "status" | "created_by" | "updated_at" | "fingerprint">;

export function toMediaItem(row: AssetRow): CmsMediaItem {
  return {
    id: row.id,
    url: cmsAssetUrl(row.key),
    fileName: row.original_name ?? cmsAssetFileName(row.key),
    mimeType: row.mime_type,
    sizeBytes: row.size_bytes,
    width: row.width,
    height: row.height,
    alt: row.alt,
    decorative: row.is_decorative,
    focus: focusPointOf(row),
    createdAt: row.created_at,
  };
}
