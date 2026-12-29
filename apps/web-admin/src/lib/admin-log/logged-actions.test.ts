import { describe, expect, test } from "bun:test";
import path from "node:path";
import ts from "typescript";
import { ADMIN_ACTIONS } from "@/lib/admin-log/actions";

// Every server action, and every route handler that takes more than a GET, runs
// its work through logged() (lib/admin-log/logged.ts). The files are found on
// disk, so a new action fails here until it does. One that changes nothing goes
// in a list below.

const SRC = path.join(import.meta.dir, "../..");

/** Actions that only read. */
const READS: Record<string, string[]> = {
  "actions/cms/authors.ts": ["searchAuthorAccountsAction"],
  "actions/cms/challenge-readme.ts": ["importChallengeReadmeAction"],
  "actions/cms/comments.ts": ["listContentCommentsAction"],
  "actions/cms/content.ts": ["loadRestoreOptionsAction"],
  "actions/cms/links.ts": ["checkLinksAction", "linkedFromAction"],
  "actions/cms/media.ts": ["findCmsImageAction", "listCmsMediaAction", "listImagesWithoutAltAction"],
  "actions/cms/people.ts": ["getCmsPersonAction", "listMentionableAdminsAction"],
  "actions/cms/preview.ts": ["listPreviewLinksAction"],
  "actions/cms/proposals.ts": ["showProposalAction"],
  "actions/cms/search.ts": ["recentPostsForPalette", "searchPostsForPalette"],
  "actions/cms/slug.ts": ["checkSlugAction"],
  "actions/discord/tickets.ts": ["getTicketSnapshot", "listTicketMembersForDashboard", "lookupDiscordNames", "searchGuildMembers"],
  "actions/nodes/auto-switcher.ts": ["getAutoSwitcherConfigForUser", "getStreamKeysForUser"],
  "actions/nodes/ingest.ts": ["getIngestNodeAction", "listIngestNodesAction"],
  "actions/nodes/keys.ts": ["listNodeKeyStatesAction"],
  "actions/nodes/obs.ts": [
    "getInstanceAction",
    "getInstanceNodeApiUrlAction",
    "getNodeAction",
    "listNodeInstancesAction",
    "listNodesAction",
  ],
  "actions/users/search.ts": ["searchUsersForPalette"],
  "actions/widget-library/widget-library.ts": ["getPendingLibraryEntries"],
};

/** Everything else that isn't an admin's action on something. */
const NOT_LOGGED: Record<string, string[]> = {
  // The admin's own session.
  "actions/auth/sign-in.ts": ["signInWithTwitch"],
  "actions/auth/sign-out.ts": ["signOut"],
  // Asks the backup servers for their state now instead of in a minute.
  "actions/backups/backups.ts": ["refreshBackups"],
  // A pass for the live monitor, a page like the others here: counts and masked names, nobody's screen.
  "actions/ws/monitor-token.ts": ["mintMonitorTokenAction"],
  // The browser's error reports.
  "app/sentry-tunnel/route.ts": ["POST"],
};

/** What an action may leave its work to instead of calling logged() itself. */
const LOGGING_HELPERS: Record<string, string> = { saveDraft: "lib/cms/save-draft.ts" };

const CHANGING_METHODS = ["POST", "PUT", "PATCH", "DELETE"];

interface Source {
  /** Every function at the top of the file, exported or not. */
  functions: Map<string, ts.Node>;
  exported: string[];
}

function parse(file: string, text: string): Source {
  const functions = new Map<string, ts.Node>();
  const exported: string[] = [];
  for (const statement of ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true).statements) {
    const isExported = ts.canHaveModifiers(statement) && !!ts.getModifiers(statement)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    if (ts.isFunctionDeclaration(statement)) {
      const name = statement.name?.text ?? "default";
      functions.set(name, statement);
      if (isExported) exported.push(name);
    } else if (ts.isVariableStatement(statement)) {
      for (const { name, initializer } of statement.declarationList.declarations) {
        if (ts.isIdentifier(name)) {
          if (initializer && ts.isArrowFunction(initializer)) functions.set(name.text, initializer);
          if (isExported) exported.push(name.text);
        } else if (isExported) {
          exported.push(...name.elements.flatMap((element) => (ts.isBindingElement(element) ? [element.name.getText()] : [])));
        }
      }
    } else if (ts.isExportDeclaration(statement) && !statement.isTypeOnly) {
      const { exportClause } = statement;
      exported.push(...(exportClause && ts.isNamedExports(exportClause) ? exportClause.elements.map((element) => element.name.text) : ["*"]));
    } else if (ts.isExportAssignment(statement)) {
      exported.push("default");
    }
  }
  return { functions, exported };
}

/** Whether a function calls logged() or one of the helpers, itself or through a function of the same file. */
function isLogged(functions: Source["functions"], name: string, seen = new Set<string>()): boolean {
  const body = functions.get(name);
  if (!body || seen.has(name)) return false;
  seen.add(name);
  let found = false;
  const visit = (node: ts.Node) => {
    if (ts.isIdentifier(node)) {
      const called = ts.isCallExpression(node.parent) && node.parent.expression === node;
      found ||= called && (node.text === "logged" || node.text in LOGGING_HELPERS);
      // Not only when it is called: `run(schema, grant)` hands it over.
      found ||= isLogged(functions, node.text, seen);
    }
    if (!found) ts.forEachChild(node, visit);
  };
  ts.forEachChild(body, visit);
  return found;
}

async function read(file: string): Promise<{ source: Source; text: string }> {
  const text = await Bun.file(path.join(SRC, file)).text();
  return { source: parse(file, text), text };
}

const files: { file: string; source: Source; names: string[] }[] = [];
for (const file of Array.from(new Bun.Glob("**/*.{ts,tsx}").scanSync(SRC)).sort()) {
  if (/\.test\.tsx?$/.test(file)) continue;
  const isRoute = /(^|\/)route\.tsx?$/.test(file);
  const { source, text } = await read(file);
  if (!isRoute && !/^\s*["']use server["']/m.test(text)) continue;
  // A route file also exports settings, such as `dynamic`.
  const names = isRoute ? source.exported.filter((name) => CHANGING_METHODS.includes(name) || name === "*") : source.exported;
  if (names.length > 0) files.push({ file, source, names });
}

const exempt = (file: string) => [...(READS[file] ?? []), ...(NOT_LOGGED[file] ?? [])];

describe("every admin action goes through the admin log", () => {
  test.each(files.map(({ file }) => file))("%s", (file) => {
    const { source, names } = files.find((entry) => entry.file === file)!;
    const missing = names.filter((name) => !exempt(file).includes(name) && !isLogged(source.functions, name));
    expect(missing).toEqual([]);
  });

  test.each(Object.entries(LOGGING_HELPERS))("the helper %s does too", async (name, file) => {
    expect(isLogged((await read(file)).source.functions, name)).toBe(true);
  });

  test("the lists name actions that exist and aren't logged", () => {
    const listed = [...new Set([...Object.keys(READS), ...Object.keys(NOT_LOGGED)])];
    const stale = listed.flatMap((file) => {
      const found = files.find((entry) => entry.file === file);
      return exempt(file).filter((name) => !found?.names.includes(name) || isLogged(found.source.functions, name)).map((name) => `${file}: ${name}`);
    });
    expect(stale).toEqual([]);
  });
});

test("the check sees an action without the log, and one that logs through a helper", () => {
  const source = parse(
    "example.ts",
    `
    export async function plain(id: string) { return remove(id); }
    export async function direct(id: string) { return logged(id, "users.ban", {}, () => ban(id)); }
    export async function throughHelper(id: string) { return decide(id); }
    export async function handedOver(id: string) { return run(id, grant); }
    async function decide(id: string) { return logged(id, "users.ban", {}, () => ban(id)); }
    async function grant(id: string) { return logged(id, "users.ban", {}, () => ban(id)); }
    `,
  );
  expect(source.exported.map((name) => [name, isLogged(source.functions, name)])).toEqual([
    ["plain", false],
    ["direct", true],
    ["throughHelper", true],
    ["handedOver", true],
  ]);
});

test("a key fits the check on admin_actions.action", () => {
  for (const key of Object.keys(ADMIN_ACTIONS)) expect(key).toMatch(/^[a-z-]{1,40}\.[a-z-]{1,60}$/);
});
