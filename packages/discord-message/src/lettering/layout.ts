// Where somebody's picture and the words go on a banner. It works like a
// flexbox with those two in it, so the names are the ones of CSS.

export const LAYOUT_DIRECTIONS = ["row", "row-reverse", "column", "column-reverse"] as const;
export type LayoutDirection = (typeof LAYOUT_DIRECTIONS)[number];

/** Along the direction. "start" is always left or top, in a reversed direction too. */
export const LAYOUT_JUSTIFY = ["start", "center", "end", "between", "around"] as const;
export type LayoutJustify = (typeof LAYOUT_JUSTIFY)[number];

/** Across the direction. */
export const LAYOUT_ALIGN = ["start", "center", "end"] as const;
export type LayoutAlign = (typeof LAYOUT_ALIGN)[number];

export const TEXT_ALIGNS = ["left", "center", "right"] as const;
export type TextAlign = (typeof TEXT_ALIGNS)[number];

/** Between the picture and the words, in percent of the usual. */
export const LAYOUT_GAP = { min: 0, max: 300 } as const;

/** What somebody picked for one banner. */
export interface BannerLayout {
  /** The picture is first. Without anything: left of the words, or above them on a tall banner. */
  direction?: LayoutDirection;
  justify?: LayoutJustify;
  align?: LayoutAlign;
  /** In percent, see LAYOUT_GAP. */
  gap?: number;
  /** Of the lines of the words, among themselves. */
  textAlign?: TextAlign;
}

const SIDE_OF = { start: "left", center: "center", end: "right" } as const;

export const isColumn = (direction: LayoutDirection): boolean => direction.startsWith("column");

/** The layout with everything filled in. `both`: there is a picture and there are words. One alone has nothing to keep away from. */
export function fullLayout(layout: BannerLayout = {}, { tall, both }: { tall?: boolean; both: boolean }): Required<BannerLayout> {
  const { align = "center", gap = 100 } = layout;
  const { direction = tall ? "column" : "row" } = layout;
  const picked = layout.justify ?? "center";
  const justify = both || picked === "start" || picked === "end" ? picked : "center";
  const usualTextAlign = (): TextAlign => {
    if (isColumn(direction)) return SIDE_OF[align];
    if (!both) return SIDE_OF[justify as LayoutAlign];
    // Every line starts at the side of the picture, or at the edge when they are kept apart.
    return (direction === "row") === (justify === "between") ? "right" : "left";
  };
  return { direction, justify, align, gap, textAlign: layout.textAlign ?? usualTextAlign() };
}

/** For a new direction: what was on the left stays there, though it is `align` in a column and `justify` in a row. */
export function turnLayout(layout: BannerLayout, from: LayoutDirection, to: LayoutDirection): BannerLayout {
  if (isColumn(from) === isColumn(to)) return layout;
  const { justify, align } = layout;
  if (justify === "between" || justify === "around") return { ...layout, align: undefined };
  return { ...layout, justify: align, align: justify };
}

/** Where the first of two things starts, and how far it is from there to the second one. */
export function spread(free: number, gap: number, justify: LayoutJustify): { start: number; gap: number } {
  switch (justify) {
    case "start":
      return { start: 0, gap };
    case "center":
      return { start: free / 2, gap };
    case "end":
      return { start: free, gap };
    case "between":
      return { start: 0, gap: gap + free };
    case "around":
      return { start: free / 4, gap: gap + free / 2 };
  }
}
