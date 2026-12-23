/**
 * The programs of our widget templates, kept as source files in
 * `widget-programs/` and carried to the database by a migration.
 *
 * In packages/schemas:
 *
 *   bun run widget-programs check
 *     Fails when the newest migration that sets a program has another text than
 *     its source file. CI runs it on every PR that touches either.
 *   bun run widget-programs migration <slug> <timestamp>
 *     Writes `supabase/migrations/<timestamp>_<slug>_program.sql` from the source file.
 *
 * Uses nothing but Node's own modules, so CI can run it without an install.
 */

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

const REPO = join(import.meta.dir, "../../..");
const SOURCES = join(import.meta.dir, "../widget-programs");
export const MIGRATIONS = join(REPO, "supabase/migrations");

/**
 * By template slug. `updateCopies`: whether a streamer's own copy of the widget
 * gets the new program too, as long as they haven't changed the old one. Widgets
 * with it left off are only new for overlays made from the template afterwards.
 */
export const WIDGET_PROGRAMS = {
  "walking-stats": { updateCopies: true },
  "auto-switcher-status": { updateCopies: false },
} as const satisfies Record<string, { updateCopies: boolean }>;

export type WidgetProgramSlug = keyof typeof WIDGET_PROGRAMS;

export function isWidgetProgramSlug(slug: string): slug is WidgetProgramSlug {
  return Object.hasOwn(WIDGET_PROGRAMS, slug);
}

export const programPath = (slug: WidgetProgramSlug) => join(SOURCES, `${slug}.js`);

/** The program as the database holds it: the file without the newline that ends it. */
export function readProgram(slug: WidgetProgramSlug): string {
  return readFileSync(programPath(slug), "utf8").replace(/\n$/, "");
}

const TAG = "$widgetjs$";

/** The statements that put `program` in the template, and in unchanged copies of it. */
export function programMigration(slug: WidgetProgramSlug, program = readProgram(slug)): string {
  if (program.includes(TAG)) throw new Error(`The program of ${slug} contains ${TAG}, which ends the SQL text.`);
  const copies = WIDGET_PROGRAMS[slug].updateCopies
    ? `
  -- Copies that streamers haven't changed. A copy has no link to its template.
  UPDATE public.overlay_widgets SET js = v_new, updated_at = now() WHERE js = v_old;
`
    : "";
  return `-- The program of the widget template ${slug}, written from
-- packages/schemas/widget-programs/${slug}.js by \`bun run widget-programs\`.
-- Change that file and write a new migration; don't edit this one.

DO $migration$
DECLARE
  v_old text;
  v_new constant text := ${TAG}${program}${TAG};
BEGIN
  SELECT js INTO v_old FROM public.overlay_widget_templates WHERE slug = '${slug}' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'widget template ${slug} is missing';
  END IF;
  IF v_old = v_new THEN
    RETURN;
  END IF;

  UPDATE public.overlay_widget_templates SET js = v_new, updated_at = now() WHERE slug = '${slug}';
${copies}END $migration$;
`;
}

/** The newest migration that writes this template's program, by file name. */
export function newestProgramMigration(slug: WidgetProgramSlug, dir = MIGRATIONS): string | null {
  const files = readdirSync(dir).filter((file) => file.endsWith(".sql")).sort().reverse();
  return files.find((file) => setsProgram(readFileSync(join(dir, file), "utf8"), slug)) ?? null;
}

// `js = ...` in an UPDATE, `js` in the column list of an INSERT. Rather one
// migration too many than one missed: the check then says which file it read.
const WRITES_JS = /\bjs\s*=|\bINSERT\s+INTO\s+public\.overlay_widget_templates\s*\([^)]*\bjs\b/i;

function setsProgram(sql: string, slug: WidgetProgramSlug): boolean {
  return sql.includes("overlay_widget_templates") && sql.includes(`'${slug}'`) && WRITES_JS.test(sql);
}

/** What is wrong with a program's migrations, or null when the newest one has the source's exact text. */
export function programProblem(slug: WidgetProgramSlug, dir = MIGRATIONS, program = readProgram(slug)): string | null {
  const source = relative(REPO, programPath(slug));
  const file = newestProgramMigration(slug, dir);
  if (!file) return `${source}: no migration puts this program in the database.`;
  const sql = readFileSync(join(dir, file), "utf8");
  if ([TAG, "$js$"].some((tag) => sql.includes(tag + program + tag))) return null;
  return (
    `${source} differs from ${file}, the newest migration that sets this program. ` +
    `Change the source file, never the SQL, then run: bun run widget-programs migration ${slug} <timestamp>`
  );
}

function main([command, slug = "", timestamp = ""]: string[]): number {
  if (command === "check") {
    const problems = Object.keys(WIDGET_PROGRAMS)
      .filter(isWidgetProgramSlug)
      .flatMap((name) => programProblem(name) ?? []);
    for (const problem of problems) console.error(process.env.GITHUB_ACTIONS ? `::error::${problem}` : problem);
    if (problems.length === 0) console.log("Every widget program matches its newest migration.");
    return problems.length === 0 ? 0 : 1;
  }
  if (command === "migration" && isWidgetProgramSlug(slug) && /^\d{14}$/.test(timestamp)) {
    const file = join(MIGRATIONS, `${timestamp}_${slug.replaceAll("-", "_")}_program.sql`);
    writeFileSync(file, programMigration(slug), { flag: "wx" });
    console.log(`Wrote ${relative(REPO, file)}`);
    return 0;
  }
  console.error(
    `Usage: bun run widget-programs check\n       bun run widget-programs migration <${Object.keys(WIDGET_PROGRAMS).join("|")}> <14-digit timestamp>`,
  );
  return 2;
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
