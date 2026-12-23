import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import {
  WIDGET_PROGRAMS,
  isWidgetProgramSlug,
  newestProgramMigration,
  programMigration,
  programProblem,
  readProgram,
} from "../scripts/widget-programs";
import { WIDGET_EDITOR_LIB_DECLARATIONS } from "../src/widgets/editor-lib-declarations";

// Reading TypeScript's DOM types takes seconds on a busy machine.
const TYPE_CHECK_TIMEOUT_MS = 60_000;

const SLUGS = Object.keys(WIDGET_PROGRAMS).filter(isWidgetProgramSlug);

/**
 * Checks a program the way it runs: a script in a page that has the globals the
 * widget editor declares. The programs carry no types of their own, so their
 * parameters are `any`, and an event is whatever its sender put in it.
 */
function typeErrors(program: string): string[] {
  const files: Record<string, string> = {
    "/globals.d.ts": `${WIDGET_EDITOR_LIB_DECLARATIONS}
interface WindowEventMap {
  onWidgetLoad: CustomEvent<any>;
  onFieldsUpdate: CustomEvent<any>;
  onEventReceived: CustomEvent<any>;
}`,
    "/program.js": program,
  };
  const options: ts.CompilerOptions = {
    allowJs: true,
    checkJs: true,
    noEmit: true,
    noImplicitAny: false,
    target: ts.ScriptTarget.ES2020,
    lib: ["lib.es2020.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
    types: [],
  };
  const host = ts.createCompilerHost(options);
  const { getSourceFile, readFile, fileExists } = host;
  host.getSourceFile = (name, version) =>
    files[name] === undefined ? getSourceFile(name, version) : ts.createSourceFile(name, files[name], version);
  host.readFile = (name) => files[name] ?? readFile(name);
  host.fileExists = (name) => name in files || fileExists(name);

  return ts.getPreEmitDiagnostics(ts.createProgram(Object.keys(files), options, host)).map((error) => {
    const line = error.file ? error.file.getLineAndCharacterOfPosition(error.start ?? 0).line + 1 : 0;
    return `${error.file?.fileName}:${line} ${ts.flattenDiagnosticMessageText(error.messageText, " ")}`;
  });
}

describe("the widget programs", () => {
  for (const slug of SLUGS) {
    test(`${slug} has no type errors`, () => {
      expect(typeErrors(readProgram(slug))).toEqual([]);
    }, TYPE_CHECK_TIMEOUT_MS);

    test(`${slug} is what the newest migration puts in the database`, () => {
      expect(programProblem(slug)).toBeNull();
    });
  }

  test("a name that doesn't exist is a type error", () => {
    const program = readProgram("walking-stats").replace("resetDistance(st.streamId)", "resetDistance(streamID)");
    expect(typeErrors(program)).toEqual([expect.stringContaining("Cannot find name 'streamID'")]);
  }, TYPE_CHECK_TIMEOUT_MS);
});

describe("the migration of a program", () => {
  const program = "/* it's a program */\n(() => { const cost = '$5'; })();";

  function withMigrations<T>(files: Record<string, string>, run: (dir: string) => T): T {
    const dir = mkdtempSync(join(tmpdir(), "widget-programs-"));
    try {
      for (const [name, sql] of Object.entries(files)) writeFileSync(join(dir, name), sql);
      return run(dir);
    } finally {
      rmSync(dir, { recursive: true });
    }
  }

  test("passes the check it is written for, and fails it once the source moves on", () => {
    withMigrations({ "20270101000000_walking_stats_program.sql": programMigration("walking-stats", program) }, (dir) => {
      expect(programProblem("walking-stats", dir, program)).toBeNull();
      expect(programProblem("walking-stats", dir, `${program} `)).toContain("20270101000000_walking_stats_program.sql");
    });
  });

  test("only the newest migration that sets this program counts", () => {
    const files = {
      "20270101000000_first.sql": programMigration("walking-stats", program),
      "20270102000000_by_hand.sql": "UPDATE public.overlay_widget_templates SET js = 'other' WHERE slug = 'walking-stats';",
      "20270103000000_other_widget.sql": programMigration("auto-switcher-status", program),
      "20270104000000_new_name.sql": "UPDATE public.overlay_widget_templates SET name = 'Walk' WHERE slug = 'walking-stats';",
    };
    withMigrations(files, (dir) => {
      expect(newestProgramMigration("walking-stats", dir)).toBe("20270102000000_by_hand.sql");
      expect(programProblem("walking-stats", dir, program)).toContain("20270102000000_by_hand.sql");
      expect(programProblem("auto-switcher-status", dir, program)).toBeNull();
    });
  });

  test("a program without a migration is a problem", () => {
    withMigrations({}, (dir) => expect(programProblem("walking-stats", dir, program)).toContain("no migration"));
  });

  test("reaches unchanged copies only for a widget that asks for it", () => {
    expect(programMigration("walking-stats", program)).toContain("UPDATE public.overlay_widgets SET js = v_new");
    expect(programMigration("auto-switcher-status", program)).not.toContain("public.overlay_widgets ");
  });

  test("refuses a program that would end the SQL text early", () => {
    expect(() => programMigration("walking-stats", "a $widgetjs$ b")).toThrow("$widgetjs$");
  });
});
