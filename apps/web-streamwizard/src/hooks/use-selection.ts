import { useState } from "react";

export type RowSelection = { isSelected: boolean; onChange(isSelected: boolean): void };

/** The rows of a table that are ticked. Only of what is on screen: a search never leaves something selected that you can't see. */
export function useSelection<Row>(rows: readonly Row[], keyOf: (row: Row) => string) {
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const selected = rows.filter((row) => picked.has(keyOf(row)));
  const isAll = rows.length > 0 && selected.length === rows.length;
  const selectAll = () => setPicked(new Set(rows.map(keyOf)));
  const clear = () => setPicked(new Set());
  const of = (row: Row): RowSelection => {
    const key = keyOf(row);
    const others = selected.map(keyOf).filter((other) => other !== key);
    return { isSelected: picked.has(key), onChange: (isSelected) => setPicked(new Set(isSelected ? [...others, key] : others)) };
  };
  return { selected, isAll, selectAll, clear, of };
}
