import { accountAssetsPrefix } from "@repo/storage/asset-key";
import { env } from "@/lib/env";

/** The public address of a file in the media library, or null where this environment has no storage set up. */
export function assetUrl(key: string): string | null {
  return env.NEXT_PUBLIC_ASSET_CDN_URL ? `${env.NEXT_PUBLIC_ASSET_CDN_URL.replace(/\/$/, "")}/${key}` : null;
}

/** What the address of every file in an account's media library starts with. */
export const accountMediaUrl = (userId: string): string | null => assetUrl(accountAssetsPrefix(userId));
