/**
 * The average over every measurement, from averages that each cover some of
 * them: a series with many counts for more than one with a few. Null when
 * there is nothing to average.
 */
export function weightedMean(parts: { mean: number; count: number }[]): number | null {
  const count = parts.reduce((sum, part) => sum + part.count, 0);
  return count > 0 ? parts.reduce((sum, part) => sum + part.mean * part.count, 0) / count : null;
}
