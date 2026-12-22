// The share card is drawn by next/og, which leaves WebP, GIF and AVIF blank.
const SHARE_CARD_TYPES = new Set(["image/png", "image/jpeg"]);

/** Whether an uploaded social image can be the share card. Any other type is replaced by the generated card. */
export function fitsShareCard(mimeType: string): boolean {
  return SHARE_CARD_TYPES.has(mimeType);
}
