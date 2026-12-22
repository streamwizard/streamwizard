/**
 * The first `max` characters of a text, one less when the cut would fall
 * inside an emoji: half of one isn't valid text, and Postgres refuses it.
 */
export function cutText(text: string, max: number): string {
  if (text.length <= max) return text;
  // An emoji is two units, and the first one alone at the end is the broken half.
  const cutsPair = /[\uD800-\uDBFF]/.test(text.charAt(max - 1));
  return text.slice(0, cutsPair ? max - 1 : max);
}
