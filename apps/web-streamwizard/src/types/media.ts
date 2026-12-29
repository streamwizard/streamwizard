import type { AssetFolder } from "@repo/supabase/queries/assets/folders";
import type { AssetKind } from "@/lib/media/asset-mime";

/** One ready file in the user's media library, with its CDN URL. */
export interface UserAsset {
  id: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  kind: AssetKind;
  url: string;
  created_at: string;
  /** Null at the top level. */
  folder_id: string | null;
}

export type MediaFolder = AssetFolder;

export interface AssetListing {
  files: UserAsset[];
  folders: MediaFolder[];
  /** Null when it couldn't be read. */
  used_bytes: number | null;
  quota_bytes: number;
}

/** One place that uses files of the library. */
export interface MediaUse {
  kind: "overlay" | "widget" | "workflow" | "discord";
  name: string;
  href: string;
  assetIds: string[];
}

/** What every action that changes the library answers with. A change that went through partly has both. */
export type MediaResult = { data: AssetListing | null; error: string | null };
