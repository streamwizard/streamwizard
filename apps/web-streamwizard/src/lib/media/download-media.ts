import { getMediaDownloads } from "@/actions/media/downloads";
import { requestOrFail } from "@/lib/actions/guard-request";
import { MAX_ASSETS_PER_CALL } from "@/schemas/assets";
import type { UserAsset } from "@/types/media";

/** A second link right after the first would cancel it, so each gets time to turn into a download. */
const BETWEEN_FILES_MS = 1000;

function follow(url: string): void {
  const link = document.createElement("a");
  link.href = url;
  link.rel = "noreferrer";
  document.body.append(link);
  link.click();
  link.remove();
}

/** Saves files on the computer, one after the other. Answers with the sentence to show when it didn't work, or null. */
export async function downloadMedia(files: UserAsset[]): Promise<string | null> {
  for (let i = 0; i < files.length; i += MAX_ASSETS_PER_CALL) {
    const assetIds = files.slice(i, i + MAX_ASSETS_PER_CALL).map((file) => file.id);
    const { data, error } = await requestOrFail(
      () => getMediaDownloads({ assetIds }),
      (message) => ({ data: null, error: message }),
    );
    if (!data) return error;
    for (const [n, url] of data.entries()) {
      if (i + n > 0) await new Promise((resolve) => setTimeout(resolve, BETWEEN_FILES_MS));
      follow(url);
    }
  }
  return null;
}
