/** Null is an empty cell: nobody knows the number, which isn't the same as zero. */
export type CsvCell = string | number | null;

/** What can be between two cells. Excel expects a semicolon where people write 1,5 and a comma where they write 1.5. */
export const CSV_SEPARATORS = [",", ";"] as const;
export type CsvSeparator = (typeof CSV_SEPARATORS)[number];

/** A spreadsheet can read text like this as a formula. Also after spaces and signs nobody sees, and with the wide signs of Asian keyboards. */
const LIKE_A_FORMULA = /^(?:[\t\r\n]|[\s\p{Cc}\p{Cf}]*[=+\-@＝＋－＠])/u;

/** The quote in front makes it plain text. */
const plainText = (text: string): string => (LIKE_A_FORMULA.test(text) ? `'${text}` : text);

const written = (cell: CsvCell): string => (typeof cell === "string" ? `"${plainText(cell).replaceAll('"', '""')}"` : (cell?.toString() ?? ""));

/**
 * A table as CSV. Text is always in quotes, so a comma, a quote or a line break
 * stays in its cell. Save it with saveCsv(), which marks it as UTF-8 for Excel.
 */
export const toCsv = (rows: readonly (readonly CsvCell[])[], separator: CsvSeparator = ","): string =>
  rows.map((row) => `${row.map(written).join(separator)}\r\n`).join("");
