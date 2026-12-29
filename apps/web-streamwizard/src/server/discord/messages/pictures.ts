import "server-only";

import { type BuiltMessage, isUploadIn, uploadedPictures } from "@repo/discord-message";
import type { DiscordServer } from "@repo/supabase/queries/discord/servers/servers";
import { accountMediaUrl } from "@/lib/media/asset-url";
import { getAssetsStorage } from "@/lib/media/assets-storage";

// The pictures streamers put on their banners and in their text blocks are files of their media library.

/** False where no storage is set up, like most development machines. */
export const pictureUploadsEnabled = (): boolean => getAssetsStorage() !== null;

export const NOT_THEIR_PICTURE = "One of the pictures isn't in your media library. Pick another one, or upload it again.";

/** Whether every picture in this message is from the media library of whoever has the server. */
export function hasOnlyOwnPictures(message: BuiltMessage, { user_id }: Pick<DiscordServer, "user_id">): boolean {
  const folder = accountMediaUrl(user_id);
  return uploadedPictures(message).every(({ url }) => folder !== null && isUploadIn(folder, url));
}
