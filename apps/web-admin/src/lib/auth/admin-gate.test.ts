import { afterAll, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import path from "node:path";

// Every route handler and every server action checks the admin itself. These
// tests find the files on disk, so a new handler or action is covered as soon as
// it exists; one that is meant to be public goes in the lists below.

const SRC = path.join(import.meta.dir, "../..");
const HTTP_METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];
const REFUSAL = "Not authorized";

/**
 * Handlers anyone may call: the liveness probe, the callback that signs an admin
 * in, and the browser's error reports, which the login page sends as well.
 */
const PUBLIC_ROUTES = ["app/api/health/ready/route.ts", "app/api/health/route.ts", "app/auth/callback/route.ts", "app/sentry-tunnel/route.ts"];
/** Signing in and out can't require a session. */
const PUBLIC_ACTIONS = ["actions/auth/sign-in.ts", "actions/auth/sign-out.ts"];
/** Lookups that answer a refused caller with an empty value instead of a message. */
const EMPTY_WHEN_REFUSED: Record<string, unknown> = { searchGuildMembers: [], lookupDiscordNames: {} };

type Exported = (...args: unknown[]) => unknown;

// The query makes a fresh copy of the module: other test files replace some
// actions with fakes, and bun keeps those for the rest of the run.
async function exportsOf(file: string): Promise<[string, Exported][]> {
  const loaded: Record<string, unknown> = await import(`${path.join(SRC, file)}?admin-gate`);
  return Object.entries(loaded).filter((entry): entry is [string, Exported] => typeof entry[1] === "function");
}

const sourceFiles = Array.from(new Bun.Glob("**/*.{ts,tsx}").scanSync(SRC))
  .filter((file) => !/\.test\.tsx?$/.test(file))
  .sort();
const routeFiles = sourceFiles.filter((file) => /(^|\/)route\.tsx?$/.test(file));
const actionFiles: string[] = [];
for (const file of sourceFiles) {
  if (/^["']use server["']/m.test(await Bun.file(path.join(SRC, file)).text())) actionFiles.push(file);
}

const adminSession = await import("@/lib/auth/admin-session");
const assertAdminModule = await import("@/lib/auth/assert-admin");
let checks = 0;

beforeAll(() => {
  spyOn(adminSession, "getAdminSession").mockImplementation(async () => {
    checks += 1;
    return { session: null, redirect: "/no-access" };
  });
  spyOn(assertAdminModule, "assertAdmin").mockImplementation(async () => {
    checks += 1;
    throw new Error(REFUSAL);
  });
});

afterAll(() => {
  mock.restore();
});

beforeEach(() => {
  checks = 0;
});

test("the public handlers and actions exist", () => {
  expect(routeFiles).toEqual(expect.arrayContaining(PUBLIC_ROUTES));
  expect(actionFiles).toEqual(expect.arrayContaining(PUBLIC_ACTIONS));
});

describe("every route handler refuses a caller without an admin session", () => {
  const gated = routeFiles.filter((file) => !PUBLIC_ROUTES.includes(file));

  test.each(gated)("%s", async (file) => {
    const handlers = (await exportsOf(file)).filter(([name]) => HTTP_METHODS.includes(name));
    expect(handlers).not.toEqual([]);

    for (const [method, handler] of handlers) {
      checks = 0;
      const response = await handler(new Request("https://admin.test/", { method }), { params: Promise.resolve({}) });
      if (!(response instanceof Response)) throw new Error(`${method} didn't answer with a Response`);
      expect({ method, checks }).toEqual({ method, checks: 1 });
      expect([401, 403], method).toContain(response.status);
    }
  });
});

describe("every server action refuses a caller who isn't an admin", () => {
  const gated = actionFiles.filter((file) => !PUBLIC_ACTIONS.includes(file));

  /** The refusal in whichever form the action reports it: thrown, `error` or `detail`. */
  async function refusalOf(action: Exported): Promise<unknown> {
    let result: unknown;
    try {
      // No arguments: an action that validates or works before the admin check
      // answers something other than the refusal.
      result = await action();
    } catch (error) {
      return error instanceof Error ? error.message : error;
    }
    if (typeof result !== "object" || result === null) return result;
    if ("error" in result) return result.error;
    return "detail" in result ? result.detail : result;
  }

  test.each(gated)("%s", async (file) => {
    const actions = await exportsOf(file);
    expect(actions).not.toEqual([]);

    for (const [name, action] of actions) {
      checks = 0;
      const refusal = await refusalOf(action);
      expect({ name, checks }).toEqual({ name, checks: 1 });
      const accepted = name in EMPTY_WHEN_REFUSED ? [EMPTY_WHEN_REFUSED[name]] : [REFUSAL, "Forbidden"];
      expect(accepted, name).toContainEqual(refusal);
    }
  });
});
