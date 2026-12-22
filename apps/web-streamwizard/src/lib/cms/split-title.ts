// Pure: a post's title as the two lines of its share card (lib/cms/og.tsx).

/**
 * A title as the share card's two lines, split near the middle on a space.
 * Long titles are cut at a word with an ellipsis so the card never wraps
 * into a third line.
 */
export function splitTitle(title: string, maxLine = 30): [string, string] {
  const words = title.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return ["Untitled", ""];
  if (words.length === 1) return [words[0]!.slice(0, maxLine), ""];
  let best = 1;
  let bestGap = Infinity;
  for (let i = 1; i < words.length; i++) {
    const gap = Math.abs(words.slice(0, i).join(" ").length - words.slice(i).join(" ").length);
    if (gap < bestGap) {
      bestGap = gap;
      best = i;
    }
  }
  const fit = (line: string) => {
    if (line.length <= maxLine) return line;
    const cut = line.slice(0, maxLine - 1);
    const space = cut.lastIndexOf(" ");
    return `${(space > maxLine / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
  };
  return [fit(words.slice(0, best).join(" ")), fit(words.slice(best).join(" "))];
}
