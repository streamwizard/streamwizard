import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { EXPORT_EXCLUSIONS, EXPORT_TABLES, TABLES_WITHOUT_USER_DATA } from "./data-export-tables";

// Guard for "Download my data" (GDPR Art. 15 and 20): every table must be
// exported, named as left out, or named as holding nothing about users.
// The table list comes from replaying supabase/migrations (create, rename,
// add column, drop), so it needs no database and catches a new table in the
// PR that adds it.

const MIGRATIONS_DIR = join(import.meta.dir, "../../../../../supabase/migrations");
const OWNER_COLUMNS = ["user_id", "broadcaster_id"];
/** Names a column gets when it points at a person, or at a row of theirs. */
const PERSON_COLUMN = /(^|_)(user_id|broadcaster_id|discord_id|scene_id|workflow_id|ticket_id|email|remote_ip)$/;

const ident = String.raw`(?:"?public"?\.)?"?(\w+)"?`;
const createRe = new RegExp(String.raw`^CREATE TABLE(?: IF NOT EXISTS)?\s+${ident}\s*\(([\s\S]*)\)$`, "i");
const dropRe = /^DROP TABLE(?: IF EXISTS)?\s+([\s\S]+)$/i;
const alterRe = new RegExp(String.raw`^ALTER TABLE(?: IF EXISTS)?(?: ONLY)?\s+${ident}\s+([\s\S]+)$`, "i");

/** Public tables and their columns after every migration has run. */
function replayMigrations(): Map<string, Set<string>> {
  const tables = new Map<string, Set<string>>();
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort();

  for (const file of files) {
    const sql = readFileSync(join(MIGRATIONS_DIR, file), "utf8")
      .replace(/--[^\n]*/g, "")
      .replace(/\$\$[\s\S]*?\$\$/g, ""); // function bodies
    for (const raw of sql.split(";")) {
      const stmt = raw.trim();
      if (/^CREATE TABLE/i.test(stmt) && /\bauth\./i.test(stmt.split("(")[0] ?? "")) continue;

      const create = createRe.exec(stmt);
      if (create) {
        const columns = new Set<string>();
        for (const line of create[2]!.split("\n")) {
          const col = /^\s*"?(\w+)"?\s+["\w]/.exec(line)?.[1];
          if (col && !/^(CONSTRAINT|PRIMARY|UNIQUE|FOREIGN|CHECK|EXCLUDE)$/i.test(col)) columns.add(col);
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
        for (const m of rest!.matchAll(/ADD COLUMN(?: IF NOT EXISTS)?\s+"?(\w+)"?/gi)) columns.add(m[1]!);
        for (const m of rest!.matchAll(/DROP COLUMN(?: IF EXISTS)?\s+"?(\w+)"?/gi)) columns.delete(m[1]!);
        const renameCol = /RENAME COLUMN\s+"?(\w+)"?\s+TO\s+"?(\w+)"?/i.exec(rest!);
        if (renameCol) {
          columns.delete(renameCol[1]!);
          columns.add(renameCol[2]!);
        }
      }
    }
  }
  return tables;
}

const tables = replayMigrations();
/** Tables whose rows come along inside another table's, such as a run's steps. */
const alongside = EXPORT_TABLES.flatMap((spec) => [...(spec.embed ?? "").matchAll(/(\w+)(?:!\w+)*\([^)]+\)/g)].map((m) => m[1]!));
const exported = new Set([...EXPORT_TABLES.map((spec) => spec.table), ...alongside]);
const withoutUserData = TABLES_WITHOUT_USER_DATA.flatMap((group) => group.tables);

describe("data export coverage", () => {
  it("reads the schema from the migrations", () => {
    // Sanity: the replay found the tables it must find, so an empty result
    // can't make the guard pass.
    expect(tables.get("clips")?.has("user_id")).toBe(true);
    expect(tables.get("stream_events")?.has("broadcaster_id")).toBe(true);
    expect(tables.has("smp_players")).toBe(false); // dropped in 20260907140000
  });

  it("exports or names every table with a user_id or broadcaster_id column", () => {
    const missing = [...tables]
      .filter(([, columns]) => OWNER_COLUMNS.some((c) => columns.has(c)))
      .map(([name]) => name)
      .filter((name) => !exported.has(name) && !(name in EXPORT_EXCLUSIONS))
      .sort();
    // A table listed here needs an entry in EXPORT_TABLES (data-export-tables.ts),
    // without secret columns, or in EXPORT_EXCLUSIONS with the reason.
    expect(missing).toEqual([]);
  });

  it("has a place for every table", () => {
    const missing = [...tables.keys()]
      .filter((name) => !exported.has(name) && !(name in EXPORT_EXCLUSIONS) && !withoutUserData.includes(name))
      .sort();
    // Does a table listed here say anything about a user, also through another
    // row of theirs? Then it goes in EXPORT_TABLES, or in EXPORT_EXCLUSIONS
    // with the reason. If not, it goes in TABLES_WITHOUT_USER_DATA.
    expect(missing).toEqual([]);
  });

  it("only calls a table free of user data when no column points at a user", () => {
    const pointing = withoutUserData.flatMap((name) =>
      [...(tables.get(name) ?? [])].filter((column) => PERSON_COLUMN.test(column)).map((column) => `${name}.${column}`),
    );
    expect(pointing).toEqual([]);
  });

  it("holds what is on an overlay, the text of a command and the answers in a ticket", () => {
    for (const table of ["overlay_items", "custom_commands", "discord_ticket_answers"]) {
      expect({ table, exported: exported.has(table) }).toEqual({ table, exported: true });
    }
  });

  it("lists only tables that exist, with the owner column they're read by", () => {
    for (const spec of EXPORT_TABLES) {
      const columns = tables.get(spec.table);
      expect({ table: spec.table, exists: columns !== undefined }).toEqual({ table: spec.table, exists: true });
      expect({ table: spec.table, column: columns?.has(spec.column) }).toEqual({ table: spec.table, column: true });
      // A misspelt column fails the whole export at runtime.
      const unknown = (spec.columns ?? "")
        .split(",")
        .map((c) => c.trim())
        .filter((c) => c && !columns?.has(c));
      expect({ table: spec.table, unknown }).toEqual({ table: spec.table, unknown: [] });
    }
    for (const name of [...Object.keys(EXPORT_EXCLUSIONS), ...withoutUserData]) {
      expect({ name, exists: tables.has(name) }).toEqual({ name, exists: true });
    }
  });

  it("holds every column of a ticket, with the form or with the rest", () => {
    const selected = EXPORT_TABLES.filter((spec) => spec.table === "discord_tickets").flatMap((spec) => spec.columns!.split(", "));
    // A new column goes with the form when the person the ticket was opened for wrote it.
    expect([...tables.get("discord_tickets")!].filter((column) => !selected.includes(column))).toEqual([]);
  });

  it("gives every list in the file its own name", () => {
    const keys = EXPORT_TABLES.map((spec) => spec.key);
    expect(keys.filter((key, index) => keys.indexOf(key) !== index)).toEqual([]);
  });

  it("names nobody else in what it holds of the user's Discord servers", () => {
    const people = /(user_id|_by|_by_discord_id|inviter\w*)$/;
    const named = EXPORT_TABLES.filter((spec) => spec.owner === "server").flatMap((spec) => {
      const selected = spec.columns ? spec.columns.split(",").map((c) => c.trim()) : [...(tables.get(spec.table) ?? [])];
      return selected.filter((column) => people.test(column)).map((column) => `${spec.table}.${column}`);
    });
    expect(named).toEqual([]);
  });

  it("never selects a secret column", () => {
    const secret = /ciphertext|_iv$|_tag$|password|(^|_)stream_key$|(^|_)output_key$|token(?!_expires)/;
    for (const spec of EXPORT_TABLES) {
      const columns = tables.get(spec.table) ?? new Set<string>();
      const selected = spec.columns ? spec.columns.split(",").map((c) => c.trim()) : [...columns];
      expect({ table: spec.table, secrets: selected.filter((c) => secret.test(c)) }).toEqual({
        table: spec.table,
        secrets: [],
      });
    }
  });
});
