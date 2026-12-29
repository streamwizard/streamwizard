import { ZERO_WIDTH_SPACE } from "./text";

// The rows of small texts in an embed. Discord calls the texts fields, and
// only knows whether one is inline: inline fields that follow each other fill
// a row to three before the next one starts, and any other field gets a row of
// its own. People pick rows of one, two or three, so everything here works on
// rows; `newRow` keeps two short rows apart, and what goes to Discord is
// filled up with fields nobody sees.

type Layoutable = { id: string; inline: boolean; newRow?: boolean };
type Texts = { name: string; value: string };

export const FIELDS_PER_ROW = 3;
/** How many texts a row can have. */
export const ROW_SIZES = [1, 2, 3] as const;
export type RowSize = (typeof ROW_SIZES)[number];

/** The fields cut into their rows. */
export function fieldRows<T extends Omit<Layoutable, "id">>(fields: readonly T[]): T[][] {
  const rows: T[][] = [];
  let open: T[] | null = null;
  for (const field of fields) {
    if (!field.inline) {
      rows.push([field]);
      open = null;
    } else if (open && open.length < FIELDS_PER_ROW && !field.newRow) {
      open.push(field);
    } else {
      open = [field];
      rows.push(open);
    }
  }
  return rows;
}

/** Whether Discord would pull texts of the next row into this one. */
const isOpen = (rows: readonly unknown[][], at: number) => {
  const [size, next] = [rows[at]?.length ?? 0, rows[at + 1]?.length ?? 0];
  return size > 1 && size < FIELDS_PER_ROW && next > 1;
};

/** The other way around: the rows as one list, each field knowing its place. */
function fromRows<T extends Layoutable>(rows: readonly T[][]): T[] {
  const kept = rows.filter((row) => row.length > 0);
  return kept.flatMap((row, at) =>
    row.map((field, i) => {
      const { newRow: _, ...rest } = field;
      return { ...rest, inline: row.length > 1, ...(i === 0 && isOpen(kept, at - 1) && { newRow: true }) } as T;
    }),
  );
}

/** How many columns each row is cut into. Rows of two that follow each other are cut in three, so that they line up. */
export const rowColumns = (rows: readonly unknown[][]): number[] =>
  rows.map((row, at) => (isOpen(rows, at) || (row.length === 2 && isOpen(rows, at - 1)) ? FIELDS_PER_ROW : row.length));

const isFilled = ({ name, value }: Texts) => Boolean(name.trim() || value.trim());

/** Only what has words in it: the rest is a box to type in, which Discord never gets. */
export const filledFields = <T extends Layoutable & Texts>(fields: readonly T[]): T[] =>
  fields.every(isFilled) ? [...fields] : fromRows(fieldRows(fields).map((row) => row.filter(isFilled)));

/** The fields as Discord gets them. It refuses an empty heading or text, so those are sent as a character that can't be seen. */
export function apiFields(fields: readonly (Layoutable & Texts)[]): (Texts & { inline: boolean })[] {
  const rows = fieldRows(filledFields(fields));
  const columns = rowColumns(rows);
  const shown = (text: string) => (text.trim() ? text : ZERO_WIDTH_SPACE);
  return rows.flatMap((row, at) => {
    const unseen = Array.from({ length: columns[at]! - row.length }, () => ({ name: ZERO_WIDTH_SPACE, value: ZERO_WIDTH_SPACE, inline: true }));
    return [...row.map(({ name, value, inline }) => ({ name: shown(name), value: shown(value), inline })), ...unseen];
  });
}

/** How many fields this takes in Discord once every box has words, with the ones nobody sees. */
export const fieldCount = (fields: readonly Layoutable[]): number => rowColumns(fieldRows(fields)).reduce((sum, columns) => sum + columns, 0);

const rowAt = <T extends Layoutable>(rows: readonly T[][], id: string) => rows.findIndex((row) => row.some((field) => field.id === id));

/** Adds a row at the end, with these in it. */
export const addFieldRow = <T extends Layoutable>(fields: readonly T[], added: readonly T[]): T[] => fromRows([...fieldRows(fields), [...added]]);

/**
 * Gives the row of a field this many texts. `make` makes the new ones. When
 * there are too many, empty ones go first; words are never lost, so what is
 * left over gets a row of its own right under it.
 */
export function resizeFieldRow<T extends Layoutable & Texts>(fields: readonly T[], id: string, size: RowSize, make: () => T): T[] {
  const rows = fieldRows(fields);
  const at = rowAt(rows, id);
  const row = rows[at];
  if (!row) return [...fields];
  const kept = [...row];
  for (let i = kept.length - 1; i >= 0 && kept.length > size; i--) if (!isFilled(kept[i]!)) kept.splice(i, 1);
  while (kept.length < size) kept.push(make());
  return fromRows([...rows.slice(0, at), kept.slice(0, size), kept.slice(size), ...rows.slice(at + 1)]);
}

/** Moves the row of a field up (-1) or down (1). Null when it is the first or the last. */
export function moveFieldRow<T extends Layoutable>(fields: readonly T[], id: string, by: -1 | 1): T[] | null {
  const rows = fieldRows(fields);
  const at = rowAt(rows, id);
  const [row, other] = [rows[at], rows[at + by]];
  if (!row || !other) return null;
  return fromRows(rows.map((each) => (each === row ? other : each === other ? row : each)));
}

/** Swaps a field with the one on its left (-1) or right (1). Null when there is none in its row. */
export function moveInFieldRow<T extends Layoutable>(fields: readonly T[], id: string, by: -1 | 1): T[] | null {
  const rows = fieldRows(fields);
  const row = rows[rowAt(rows, id)] ?? [];
  const from = row.findIndex((field) => field.id === id);
  const [field, other] = [row[from], row[from + by]];
  if (!field || !other) return null;
  return fromRows(rows.map((each) => (each === row ? row.map((one) => (one === field ? other : one === other ? field : one)) : each)));
}

export const removeField = <T extends Layoutable>(fields: readonly T[], id: string): T[] =>
  fromRows(fieldRows(fields).map((row) => row.filter((field) => field.id !== id)));

export function removeFieldRow<T extends Layoutable>(fields: readonly T[], id: string): T[] {
  const rows = fieldRows(fields);
  return fromRows(rows.filter((_, at) => at !== rowAt(rows, id)));
}

/** Where a dragged field lands, relative to the field it was dropped on. */
export type FieldDropSide = "left" | "right" | "above" | "below";

/** Whether a dragged field can go in the row of another one. */
export function hasRoomFor(fields: readonly Layoutable[], fieldId: string, targetId: string): boolean {
  const rows = fieldRows(fields);
  const row = rows[rowAt(rows, targetId)];
  return row !== undefined && (row.length < FIELDS_PER_ROW || row.some((field) => field.id === fieldId));
}

/**
 * Moves a field next to another one: left and right in its row, above and
 * below in a row of its own. Changes nothing for an unknown id, and where the
 * row is full.
 */
export function dropField<T extends Layoutable>(fields: readonly T[], fieldId: string, targetId: string, side: FieldDropSide): T[] {
  const moved = fields.find((field) => field.id === fieldId);
  const beside = side === "left" || side === "right";
  if (!moved || fieldId === targetId || (beside ? !hasRoomFor(fields, fieldId, targetId) : !fields.some(({ id }) => id === targetId))) return [...fields];

  const rows = fieldRows(fields);
  const target = rowAt(rows, targetId);
  return fromRows(
    rows.flatMap((row, at) => {
      const rest = row.filter((field) => field !== moved);
      if (at !== target) return [rest];
      if (side === "above") return [[moved], rest];
      if (side === "below") return [rest, [moved]];
      return [rest.flatMap((field) => (field.id !== targetId ? [field] : side === "left" ? [moved, field] : [field, moved]))];
    }),
  );
}
