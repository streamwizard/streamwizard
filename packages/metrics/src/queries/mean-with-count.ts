import { assertValidFluxDuration } from "../query-client";

/**
 * Flux for the mean of every series in `source` per window (column `mean`),
 * with the number of measurements it is over (column `count`). The count is
 * what lets a reader put series together: a mean of means weighs one slow
 * request as much as a thousand fast ones.
 */
export function meanWithCount(source: string, window: string): string {
  assertValidFluxDuration(window, "window");
  return `
    data = ${source}
    means = data
      |> aggregateWindow(every: ${window}, fn: mean, createEmpty: false)
      |> set(key: "_field", value: "mean")
    counts = data
      |> aggregateWindow(every: ${window}, fn: count, createEmpty: false)
      |> toFloat()
      |> set(key: "_field", value: "count")
    union(tables: [means, counts])
      |> pivot(rowKey: ["_time"], columnKey: ["_field"], valueColumn: "_value")`;
}
