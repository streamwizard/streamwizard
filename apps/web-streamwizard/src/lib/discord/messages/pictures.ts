import { MAX_BANNER_PIXELS, validateBannerImage } from "@repo/discord-message";
import type { UserAsset } from "@/types/media";

const pixelsOf = (url: string): Promise<number> =>
  new Promise((resolve) => {
    const picture = new Image();
    picture.onload = () => resolve(picture.naturalWidth * picture.naturalHeight);
    picture.onerror = () => resolve(0);
    picture.src = url;
  });

/** Throws the sentence to show when Discord or our bot can't use this file. The media library takes more than they do. */
export async function checkPicture({ mime_type: type, size_bytes: size, url }: UserAsset): Promise<void> {
  const [issue] = validateBannerImage({ type, size });
  if (issue) throw new Error(issue.message);
  const pixels = await pixelsOf(url);
  if (pixels === 0) throw new Error("We can't read that picture. Use another one.");
  if (pixels > MAX_BANNER_PIXELS) throw new Error("That picture has too many pixels. Make it smaller first.");
}
