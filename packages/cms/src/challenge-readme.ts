// Reads a challenge's commands and settings out of its README in
// streamwizard/minecraft-challenges, so the README stays the one place they
// are written down. web-admin runs it on import; the result is saved into the
// challenge fields like anything typed in the editor.
//
// What it looks for (the layout every challenge README uses):
//   - a table with a "Command" column: one command per row, plus its
//     "What it does" column
//   - tables with "Setting" and "Default" columns, under a `### <category>`
//     heading: one setting per row, plus "What it does" and the config.yml key
// Everything else (prose, code blocks, other tables) is ignored.

import {
  type ChallengeCommand,
  type ChallengeSetting,
  parseChallengeCommands,
  parseChallengeSettings,
} from "./challenge";

export interface ChallengeReadme {
  commands: ChallengeCommand[];
  settings: ChallengeSetting[];
}

/** Splits a Markdown table row into cells. A `|` inside `code` or escaped as `\|` stays in its cell. */
export function splitTableRow(line: string): string[] {
  const cells: string[] = [];
  let cell = "";
  let inCode = false;
  const row = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  for (let i = 0; i < row.length; i++) {
    const char = row[i];
    if (char === "\\" && row[i + 1] === "|") {
      cell += "|";
      i++;
    } else if (char === "`") {
      inCode = !inCode;
      cell += char;
    } else if (char === "|" && !inCode) {
      cells.push(cell.trim());
      cell = "";
    } else {
      cell += char;
    }
  }
  cells.push(cell.trim());
  return cells;
}

const SEPARATOR = /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?$/;

/** `play-seconds` -> play-seconds. Only when the whole cell is one code span. */
function unwrapCode(cell: string): string {
  const match = /^`([^`]+)`$/.exec(cell.trim());
  return match ? match[1]! : cell.trim();
}

function headerKey(cell: string): string {
  return unwrapCode(cell).toLowerCase().replace(/\s+/g, " ").trim();
}

function columnIndex(header: string[], test: (key: string) => boolean): number {
  return header.findIndex((cell) => test(headerKey(cell)));
}

interface Table {
  /** The closest `###` heading above the table, unwrapped and lower-cased. */
  category: string | null;
  header: string[];
  rows: string[][];
}

function readTables(markdown: string): Table[] {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const tables: Table[] = [];
  let category: string | null = null;
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const heading = /^(#{1,6})\s+(.*)$/.exec(line.trim());
    if (heading) {
      category = heading[1]!.length >= 3 ? unwrapCode(heading[2]!.trim()).toLowerCase() : null;
      continue;
    }
    if (!line.trim().startsWith("|") || !SEPARATOR.test((lines[i + 1] ?? "").trim())) continue;
    const table: Table = { category, header: splitTableRow(line), rows: [] };
    i += 2;
    while (i < lines.length && lines[i]!.trim().startsWith("|")) {
      table.rows.push(splitTableRow(lines[i]!));
      i++;
    }
    i--;
    tables.push(table);
  }
  return tables;
}

const isDescription = (key: string) => key === "what it does" || key === "description";

/** Commands and settings from a challenge README. Empty lists when it has none. */
export function parseChallengeReadme(markdown: string): ChallengeReadme {
  const commands: unknown[] = [];
  const settings: unknown[] = [];
  for (const table of readTables(markdown)) {
    const command = columnIndex(table.header, (key) => key === "command");
    const setting = columnIndex(table.header, (key) => key === "setting");
    const fallback = columnIndex(table.header, (key) => key === "default");
    const description = columnIndex(table.header, isDescription);
    if (command >= 0) {
      for (const row of table.rows) {
        commands.push({ command: unwrapCode(row[command] ?? ""), description: row[description] ?? "" });
      }
    } else if (setting >= 0 && fallback >= 0 && table.category) {
      const configKey = columnIndex(table.header, (key) => key.includes("config") || key === "key");
      for (const row of table.rows) {
        settings.push({
          category: table.category,
          name: unwrapCode(row[setting] ?? ""),
          default: unwrapCode(row[fallback] ?? ""),
          description: row[description] ?? "",
          config_key: configKey >= 0 ? unwrapCode(row[configKey] ?? "") : "",
        });
      }
    }
  }
  return { commands: parseChallengeCommands(commands), settings: parseChallengeSettings(settings) };
}
