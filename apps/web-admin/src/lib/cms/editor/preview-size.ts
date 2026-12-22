// How wide the page in the preview pane is. The pane is about 600 px, so a
// computer-sized page is drawn at its real width and then scaled down: that way
// it gets the layout it has on a real screen. Pure: the pane's size comes in.

/** `fit` is as wide as the pane. */
export type PreviewSize = "fit" | "phone" | "desktop";

const PAGE_WIDTHS: Record<Exclude<PreviewSize, "fit">, number> = { phone: 390, desktop: 1280 };

interface FrameBox {
  width: number;
  height: number;
  scale: number;
  /** Space on the left, so a page that is narrower than the pane sits in the middle. */
  left: number;
}

/** The frame for a page of this size. Null when it just fills the pane, or the pane isn't on screen. */
export function frameBox(size: PreviewSize, pane: { width: number; height: number } | null): FrameBox | null {
  if (size === "fit" || !pane || pane.width <= 0 || pane.height <= 0) return null;
  const width = PAGE_WIDTHS[size];
  const scale = Math.min(1, pane.width / width);
  return { width, height: pane.height / scale, scale, left: (pane.width - width * scale) / 2 };
}
