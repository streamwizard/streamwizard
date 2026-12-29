import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Only for tests: what the database looks like after every migration, read from
// supabase/migrations (create, rename, add column, drop). It needs no database,
// so a test catches a new table in the PR that adds it.

const MIGRATIONS_DIR = join(import.meta.dir, "../../../../supabase/migrations");

const ident = String.raw`(?:"?public"?\.)?"?(\w+)"?`;
const createRe = new RegExp(String.raw`^CREATE TABLE(?: IF NOT EXISTS)?\s+${ident}\s*\(([\s\S]*)\)$`, "i");
const dropRe = /^DROP TABLE(?: IF EXISTS)?\s+([\s\S]+)$/i;
const alterRe = new RegExp(String.raw`^ALTER TABLE(?: IF EXISTS)?(?: ONLY)?\s+${ident}\s+([\s\S]+)$`, "i");

/** The text of every migration without its comments, the oldest first. */
const migrations = (): string[] =>
  readdirSync(MIGRATIONS_DIR)
    .filter((file) => file.endsWith(".sql"))
    .sort()
    .map((file) => readFileSync(join(MIGRATIONS_DIR, file), "utf8").replace(/--[^\n]*/g, ""));

/** Public tables after every migration has run: their columns, each with its type. */
export function replayMigrations(): Map<string, Map<string, string>> {
  const tables = new Map<string, Map<string, string>>();
  for (const migration of migrations()) {
    const sql = migration.replace(/\$\$[\s\S]*?\$\$/g, ""); // function bodies
    for (const raw of sql.split(";")) {
      const stmt = raw.trim();
      if (/^CREATE TABLE/i.test(stmt) && /\bauth\./i.test(stmt.split("(")[0] ?? "")) continue;

      const create = createRe.exec(stmt);
      if (create) {
        const columns = new Map<string, string>();
        for (const line of create[2]!.split("\n")) {
          const [, col, type = ""] = /^\s*"?(\w+)"?\s+"?(\w+)/.exec(line) ?? [];
          if (col && !/^(CONSTRAINT|PRIMARY|UNIQUE|FOREIGN|CHECK|EXCLUDE)$/i.test(col)) columns.set(col, type.toLowerCase());
        }
        tables.set(create[1]!, columns);
        continue;
      }

      const drop = dropRe.exec(stmt);
      if (drop) {
        for (const name of drop[1]!.split(",")) {
          tables.delete(name.replace(/"/g, "").replace(/CASCADE|RESTRICT|public\./gi, "").trim());
        }
        continue;
      }

      const alter = alterRe.exec(stmt);
      if (alter) {
        const [, table, rest] = alter;
        const rename = /^RENAME TO\s+"?(\w+)"?/i.exec(rest!);
        if (rename && tables.has(table!)) {
          tables.set(rename[1]!, tables.get(table!)!);
          tables.delete(table!);
          continue;
        }
        const columns = tables.get(table!);
        if (!columns) continue;
        for (const m of rest!.matchAll(/ADD COLUMN(?: IF NOT EXISTS)?\s+"?(\w+)"?\s+"?(\w+)/gi)) columns.set(m[1]!, m[2]!.toLowerCase());
        for (const m of rest!.matchAll(/DROP COLUMN(?: IF EXISTS)?\s+"?(\w+)"?/gi)) columns.delete(m[1]!);
        const renameCol = /RENAME COLUMN\s+"?(\w+)"?\s+TO\s+"?(\w+)"?/i.exec(rest!);
        if (renameCol) {
          columns.set(renameCol[2]!, columns.get(renameCol[1]!) ?? "");
          columns.delete(renameCol[1]!);
        }
      }
    }
  }
  return tables;
}

/** The body of a function as the last migration that defines it leaves it. */
export function functionBody(name: string): string {
  const define = new RegExp(String.raw`CREATE (?:OR REPLACE )?FUNCTION\s+${ident.replace(String.raw`(\w+)`, name)}\s*\([\s\S]*?\$\$([\s\S]*?)\$\$`, "gi");
  const body = [...migrations().join("\n").matchAll(define)].at(-1)?.[1];
  if (body === undefined) throw new Error(`No migration defines ${name}()`);
  return body;
}
