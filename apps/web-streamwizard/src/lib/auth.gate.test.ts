import { afterAll, beforeAll, describe, expect, mock, spyOn, test } from "bun:test";
import path from "node:path";
import { Axios } from "axios";
import { redirect } from "next/navigation";
import { NextRequest } from "next/server";
import { DEFAULT_CLIPS_WIDGET_CONFIG } from "@repo/ui/components/overlay/types/clips";

// Every server action and route handler checks the session itself, before it
// does anything else. These tests find the files on disk and call each one
// without a session, so a new action or route is covered as soon as it exists.
// A new route anyone may call goes in the lists below, with its reason.

const SRC = path.join(import.meta.dir, "..");
const HTTP_METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];
const SIGNED_OUT = "signed out";

/** Signing in and out can't ask for a session. A viewer has no account: theirs act on what Discord just proved about the browser. */
const PUBLIC_ACTIONS = ["actions/auth/login.ts", "actions/auth/logout.ts", "actions/discord/viewer-link.ts"];

/** These work on the account itself, also when it has no Twitch channel, so they start with tryUser(). */
const ACCOUNT_ACTIONS = ["deleteAccount", "signOutEverywhere"];

/**
 * Actions that answer a signed-out caller without words. They answer input they
 * can't use the same way, so they are also called with input they accept.
 */
const WORDLESS: Record<string, { answer: unknown; input: unknown[] }> = {
  // Shown as "nothing found" or "nothing granted yet".
  getTwitchFeatureGrants: { answer: [], input: [] },
  searchTwitchChannels: { answer: null, input: ["streamer"] },
  searchTwitchCategories: { answer: null, input: ["chess"] },
  LookupTwitchUser: { answer: undefined, input: ["1001"] },
  LookupTwitchGame: { answer: undefined, input: ["1001"] },
  getTwitchChannel: { answer: null, input: ["1001"] },
  getVideo: { answer: null, input: ["1001"] },
  // The onboarding wizard and the setup card only ask whether it was saved.
  saveOnboardingProgress: { answer: false, input: [{}] },
  completeOnboarding: { answer: false, input: [{}] },
  answerSetupBlocker: { answer: false, input: [{ answer: "other" }] },
  dismissSetupBlocker: { answer: false, input: [] },
  // Nobody pressed anything: an open page looks again, and keeps what it has.
  showDiscordServerNow: { answer: undefined, input: ["90000000000000002"] },
  readDiscordChoicesNow: { answer: null, input: [] },
  readQueueNow: { answer: null, input: [] },
  // The player in the overlay editor asks again by itself.
  getNextPreviewClip: { answer: { status: "failed", cursor: null }, input: [DEFAULT_CLIPS_WIDGET_CONFIG, null, []] },
};

const PUBLIC_ROUTES = [
  // The same answer for every visitor: the health probes, generated files, Google's fonts.
  "app/api/health/route.ts",
  "app/api/health/ready/route.ts",
  "app/.well-known/security.txt/route.ts",
  "app/llms.txt/route.ts",
  // Android asks for it to know which app may open the sign-in link.
  "app/.well-known/assetlinks.json/route.ts",
  "app/api/fonts/[sheet]/route.ts",
  "app/api/fonts/files/[...path]/route.ts",
  "app/api/fonts/google-catalog/route.ts",
  // The browser's error reports, which signed-out pages send as well.
  "app/sentry-tunnel/route.ts",
  // The comments under a public post. A session only adds the reader's own.
  "app/api/reader-comments/[contentId]/route.ts",
];

/** Routes that ask for something else than a session, and what they answer without it. */
const OTHER_PROOF: Record<string, (string | number)[]> = {
  // The secret web-admin and rest-api send. Without one set, the route doesn't exist.
  "app/api/revalidate/route.ts": [401, 404],
  // The token of a preview link, in the path.
  "app/(public)/preview/[token]/sharing/image/route.ts": [404],
  // The code of a sign-in, which becomes the session.
  "app/(auth)/auth/callback/twitch/route.ts": ["/auth/auth-code-error"],
  "app/(auth)/auth/callback/discord/route.ts": ["/auth/auth-code-error"],
  // A visit to Discord that this browser started, by a viewer without an account.
  "app/(auth)/auth/callback/discord/viewer-link/route.ts": ["/discord/link"],
  "app/(auth)/auth/callback/discord/viewer-unlink/route.ts": ["/discord/link/disconnect"],
  // The start of that visit: a click on our own page.
  "app/(auth)/auth/link/discord/viewer-link/route.ts": ["/discord/link"],
  "app/(auth)/auth/link/discord/viewer-unlink/route.ts": ["/discord/link/disconnect"],
};

/** Routes that look at the request before the session get one they accept. */
const REQUESTS: Record<string, { params?: Record<string, string>; init?: { headers: HeadersInit; body?: string } }> = {
  "app/api/twitch/assets/[resource]/route.ts": { params: { resource: "goals" } },
  "app/api/activity/route.ts": {
    init: { headers: { "sec-fetch-site": "same-origin" }, body: JSON.stringify({ event: "clip_played" }) },
  },
  "app/(auth)/auth/link/discord/viewer-link/route.ts": { init: { headers: { "sec-fetch-site": "cross-site" } } },
  "app/(auth)/auth/link/discord/viewer-unlink/route.ts": { init: { headers: { "sec-fetch-site": "cross-site" } } },
};

type Exported = (...args: unknown[]) => unknown;

// The query makes a fresh copy of the module: other test files replace some
// modules with fakes, and bun keeps those for the rest of the run.
async function exportsOf(file: string): Promise<[string, Exported][]> {
  const loaded: Record<string, unknown> = await import(`${path.join(SRC, file)}?auth-gate`);
  return Object.entries(loaded).filter((entry): entry is [string, Exported] => typeof entry[1] === "function");
}

const sourceFiles = Array.from(new Bun.Glob("**/*.{ts,tsx}").scanSync({ cwd: SRC, dot: true }))
  .filter((file) => !/\.test\.tsx?$/.test(file))
  .sort();
const routeFiles = sourceFiles.filter((file) => /^app\/(.+\/)?route\.tsx?$/.test(file));
/** Files with the directive, at the top or inside a function. */
const actionFiles: string[] = [];
for (const file of sourceFiles) {
  if (/(^|[{;])\s*["']use server["']/m.test(await Bun.file(path.join(SRC, file)).text())) actionFiles.push(file);
}

/** The session checks one call made. */
let checks: string[] = [];
/** What one call used that needs a session: the database, the network, an error report. */
let reached: string[] = [];

function reach(what: string): never {
  reached.push(what);
  throw new Error(`${what} was used without a session`);
}

/** Has only what `known` holds. Anything else asked of it is a use without a session. */
function closed(name: string, known: Record<string, unknown> = {}): unknown {
  return new Proxy(known, {
    get: (target, key) => (key in target || key === "then" ? target[String(key)] : reach(`${name}.${String(key)}`)),
  });
}

const signedOutClient = closed("supabase", {
  auth: closed("supabase.auth", {
    getUser: async () => {
      checks.push("getUser");
      return { data: { user: null }, error: null };
    },
    getClaims: async () => {
      checks.push("getClaims");
      return { data: null, error: null };
    },
  }),
});

const realServer = { ...(await import("@repo/supabase/next/server")) };
const realAdmin = { ...(await import("@repo/supabase/next/admin")) };
const auth = await import("@/lib/auth");
const sentry = await import("@repo/sentry");

beforeAll(() => {
  mock.module("@repo/supabase/next/server", () => ({ ...realServer, createClient: async () => signedOutClient }));
  mock.module("@repo/supabase/next/admin", () => ({
    ...realAdmin,
    createAdminClient: () => reach("createAdminClient"),
    supabaseAdmin: closed("supabaseAdmin"),
  }));
  spyOn(auth, "tryAuthContext").mockImplementation(async () => {
    checks.push("tryAuthContext");
    return null;
  });
  spyOn(auth, "getAuthContext").mockImplementation(async () => {
    checks.push("getAuthContext");
    throw new Error("Unauthenticated");
  });
  spyOn(auth, "getAuthContextOrRedirect").mockImplementation(async () => {
    checks.push("getAuthContextOrRedirect");
    redirect("/login");
  });
  spyOn(auth, "tryUser").mockImplementation(async () => {
    checks.push("tryUser");
    return null;
  });
  spyOn(globalThis, "fetch").mockImplementation((async () => reach("fetch")) as unknown as typeof fetch);
  spyOn(Axios.prototype, "request").mockImplementation(async () => reach("axios"));
  spyOn(sentry, "reportError").mockImplementation(() => void reached.push("reportError"));
});

afterAll(() => {
  mock.restore();
  mock.module("@repo/supabase/next/server", () => realServer);
  mock.module("@repo/supabase/next/admin", () => realAdmin);
});

test("server actions live in src/actions and nowhere else", () => {
  expect(actionFiles).toEqual(sourceFiles.filter((file) => file.startsWith("actions/")));
});

test("the exceptions exist", () => {
  expect(actionFiles).toEqual(expect.arrayContaining(PUBLIC_ACTIONS));
  expect(routeFiles).toEqual(expect.arrayContaining([...PUBLIC_ROUTES, ...Object.keys(OTHER_PROOF)]));
});

describe("every server action refuses a signed-out caller before anything else", () => {
  /** SIGNED_OUT for a sentence that says so and for a trip to the login page, otherwise the answer itself. */
  async function answerOf(action: Exported, input: unknown[]): Promise<unknown> {
    try {
      const answer = await action(...input);
      if (typeof answer !== "object" || answer === null) return answer;
      const { error, message = error } = answer as { error?: unknown; message?: unknown };
      const saysSo = /^(Unauthorized$|Unauthenticated$|Not signed in$|You're signed out\.|(Your s|S)ession (ran out|expired)\.)/;
      return typeof message === "string" && saysSo.test(message) ? SIGNED_OUT : answer;
    } catch (error) {
      const { digest, message } = error as { digest?: unknown; message?: unknown };
      const toLogin = typeof digest === "string" && /^NEXT_REDIRECT;\w+;\/login;/.test(digest);
      return toLogin || message === "Unauthenticated" ? SIGNED_OUT : error;
    }
  }

  test.each(actionFiles.filter((file) => !PUBLIC_ACTIONS.includes(file)))("%s", async (file) => {
    const actions = await exportsOf(file);
    expect(actions).not.toEqual([]);

    for (const [name, action] of actions) {
      const wordless = WORDLESS[name];
      const allowed = ACCOUNT_ACTIONS.includes(name) ? ["tryUser"] : ["tryAuthContext", "getAuthContext", "getAuthContextOrRedirect"];
      // No arguments: an action that looks at its input first answers about the
      // input, or never asks for the session.
      for (const input of wordless ? [[], wordless.input] : [[]]) {
        checks = [];
        reached = [];
        const answer = await answerOf(action, input);
        expect({ name, checks, reached, answer }).toEqual({
          name,
          checks: [expect.stringMatching(new RegExp(`^(${allowed.join("|")})$`))],
          reached: [],
          answer: wordless ? wordless.answer : SIGNED_OUT,
        });
      }
    }
  });
});

describe("route handlers", () => {
  /** The status, or the path it redirects to. */
  async function call(file: string, method: string, handler: Exported): Promise<string | number> {
    const { params = {}, init } = REQUESTS[file] ?? {};
    checks = [];
    reached = [];
    const request = new NextRequest("https://streamwizard.test/", { method, ...init });
    const response = await handler(request, { params: Promise.resolve(params) });
    if (!(response instanceof Response)) throw new Error(`${method} didn't answer with a Response`);
    const location = response.headers.get("location");
    return location ? new URL(location).pathname : response.status;
  }

  async function handlersOf(file: string): Promise<[string, Exported][]> {
    const handlers = (await exportsOf(file)).filter(([name]) => HTTP_METHODS.includes(name));
    expect(handlers).not.toEqual([]);
    return handlers;
  }

  const open = new Set([...PUBLIC_ROUTES, ...Object.keys(OTHER_PROOF)]);
  test.each(routeFiles.filter((file) => !open.has(file)))("refuses a signed-out caller: %s", async (file) => {
    for (const [method, handler] of await handlersOf(file)) {
      const answer = await call(file, method, handler);
      expect({ method, checks: checks.length, reached }).toEqual({ method, checks: 1, reached: [] });
      expect([401, 403, "/login"], method).toContain(answer);
    }
  });

  test.each(Object.entries(OTHER_PROOF))("refuses a caller without its own proof: %s", async (file, refusals) => {
    for (const [method, handler] of await handlersOf(file)) {
      const answer = await call(file, method, handler);
      expect({ method, reached }).toEqual({ method, reached: [] });
      expect(refusals, method).toContain(answer);
    }
  });
});
