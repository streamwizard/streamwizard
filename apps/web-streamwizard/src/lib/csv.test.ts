import { expect, test } from "bun:test";
import { type CsvSeparator, toCsv } from "./csv";

/** Reads a file the way a spreadsheet does (RFC 4180): cells in quotes can have anything in them. */
function readCsv(csv: string, separator: CsvSeparator = ","): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  for (let at = 0; at < csv.length; ) {
    let cell = "";
    if (csv[at] === '"') {
      for (at++; csv[at] !== '"' || csv[at + 1] === '"'; at++) {
        cell += csv[at];
        if (csv[at] === '"') at++;
      }
      at++;
    } else while (csv[at] !== separator && csv[at] !== "\r") cell += csv[at++];
    row.push(cell);
    if (csv[at] === separator) at++;
    else {
      expect(csv.slice(at, at + 2)).toBe("\r\n");
      at += 2;
      rows.push(row);
      row = [];
    }
  }
  return rows;
}

test.each([",", ";"] as const)("every name stays in its own cell, with %p between them", (separator) => {
  const names = ["#memes, art; and more", 'The "best" link', "two\nlines", "two\r\nlines", "#🎮-gaming", "café", "a=b", "é, \"\n🎉"];
  const rows = names.map((name, index) => [name, index, null]);
  expect(readCsv(toCsv(rows, separator), separator)).toEqual(names.map((name, index) => [name, String(index), ""]));
});

test("ends every line the way Excel does, and tells an unknown number from zero", () => {
  expect(toCsv([["Date", "Messages"], ["2026-12-30", 0], ["2026-12-31", null]])).toBe('"Date","Messages"\r\n"2026-12-30",0\r\n"2026-12-31",\r\n');
});

test("a name never runs as a formula", () => {
  for (const name of ["=1+1", "+1", "-1", "@SUM(A1)", "\t=1", "\r=1", "\n=1", "  =1", "\u00a0=1", "\u200b=1", "\ufeff@x", "\u0000=1", "＝1+1", "\tplain", "\rplain", '=HYPERLINK("https://example.com","Click, please")']) {
    expect(readCsv(toCsv([[name, 1]]))).toEqual([[`'${name}`, "1"]]);
  }
  for (const name of ["#general", "My = page", "TikTok - bio", " spaced", "2026-12-30", "🎉=", ""]) expect(readCsv(toCsv([[name]]))).toEqual([[name]]);
});
