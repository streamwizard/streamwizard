// The part of an image that stays in view where the image is cropped: a card's
// cover, a share image, an avatar. It is stored with the image.

/** In whole percentages from the top left. */
export interface FocusPoint {
  x: number;
  y: number;
}

/** What a crop shows without a focus point. */
export const MIDDLE: Readonly<FocusPoint> = { x: 50, y: 50 };

const percentage = (value: unknown): number | null =>
  typeof value === "number" && value >= 0 && value <= 100 ? value : null;

/**
 * The focus point of an image as it is stored, in cms_assets or in a published
 * post. The middle when it has none: a post that was published or cached
 * before images had one.
 */
export function focusPointOf(image: { focus_x?: unknown; focus_y?: unknown }): FocusPoint {
  const x = percentage(image.focus_x);
  const y = percentage(image.focus_y);
  return x === null || y === null ? { ...MIDDLE } : { x, y };
}

/** The CSS `object-position` that keeps the point in view, whatever the shape of the crop. */
export function objectPosition({ x, y }: FocusPoint): string {
  return `${x}% ${y}%`;
}
