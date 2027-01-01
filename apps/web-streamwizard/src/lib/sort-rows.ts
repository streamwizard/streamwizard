/** Which column a table is sorted by. `isReversed`: the other way than that column starts with. */
export type Sort<Column extends string = string> = { by: Column; isReversed: boolean };

const compare = (a: string | number, b: string | number): number => (typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b)));

type SortRules<Row> = {
  isReversed: boolean;
  /** What the column sorts by. Null when a row has nothing there: those are always last. */
  valueOf(row: Row): string | number | null;
  nameOf(row: Row): string;
  /** What needs the streamer is always on top. */
  needsYou(row: Row): boolean;
};

/** The rows of a table by one column. Equal ones are by name. */
export function sortRows<Row>(rows: readonly Row[], { isReversed, valueOf, nameOf, needsYou }: SortRules<Row>): Row[] {
  return rows.toSorted((a, b) => {
    const [first, second] = [valueOf(a), valueOf(b)];
    const missing = Number(first === null) - Number(second === null);
    const order = first === null || second === null ? 0 : compare(first, second);
    return Number(needsYou(b)) - Number(needsYou(a)) || missing || (isReversed ? -order : order) || compare(nameOf(a), nameOf(b));
  });
}
