import type { CsvSeparator } from "@/lib/csv";

/** Hands a file to the browser, which saves it under `name`. */
export function saveFile(name: string, text: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

/** Without this mark in front Excel doesn't read the file as UTF-8, and breaks emoji and accents. */
const UTF8_MARK = "\uFEFF";

/** The mark is added here and not on the server: reading an answer as text can take it off. */
export const saveCsv = (name: string, csv: string): void => saveFile(name, UTF8_MARK + csv, "text/csv;charset=utf-8");

/** The separator a spreadsheet on this computer most likely expects, by how it writes 1.5. */
export const csvSeparator = (locale?: string): CsvSeparator => (new Intl.NumberFormat(locale).format(1.5).includes(",") ? ";" : ",");
