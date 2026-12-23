import { existsSync, readFileSync, statSync } from "node:fs";
import type { BrowserContext, Request } from "@playwright/test";
import { CDN_URL } from "./env";
import { bridgeRealtime } from "./realtime";
import { logOf, SERVERS, type ServerName } from "./servers";

// Fails a test when something broke on the way, also when its own checks
// pass: an error screen, an error nobody caught, a server that answered 500.

/** The heading of every page the apps show instead of the one that broke. */
const ERROR_SCREENS = [
  "This page didn't load",
  "Can't check your sign-in right now",
  "An unexpected error has occurred",
  "Internal Server Error",
  "Application error",
  "Something went wrong",
];
/** Analytics and metrics are off here, and say so. */
const NOT_SET_UP_HERE = [/You must initialize PostHog/, /Write to InfluxDB failed/];
const SCREEN_SEEN = "[e2e] error screen:";

const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

/** Runs in the page: says it on the console as soon as an error screen is there, also one that goes away again. */
function reportScreens([screens, prefix]: [string[], string]) {
  const seen = new Set<string>();
  const look = () => {
    for (const heading of document.querySelectorAll("h1, h2")) {
      const text = heading.textContent ?? "";
      const screen = screens.find((candidate) => text.replaceAll("\u2019", "'").includes(candidate));
      if (!screen || seen.has(screen)) continue;
      seen.add(screen);
      console.error(prefix, screen);
    }
  };
  new MutationObserver(look).observe(document, { childList: true, subtree: true, characterData: true });
}

const isLocal = (url: URL) => url.hostname === "localhost" || url.hostname === "127.0.0.1";
const what = (request: Request) => `${request.method()} ${request.url()}`;

export class Watch {
  readonly #problems: string[] = [];
  readonly #expected: RegExp[] = [...NOT_SET_UP_HERE];
  readonly #logs = new Map<ServerName, number>();

  constructor() {
    for (const name of SERVERS) this.#logs.set(name, existsSync(logOf(name)) ? statSync(logOf(name)).size : 0);
  }

  /** Something this test breaks on purpose. */
  expect(problem: RegExp) {
    this.#expected.push(problem);
  }

  async add(context: BrowserContext) {
    const problem = (text: string) => this.#problems.push(text);
    await context.addInitScript(reportScreens, [ERROR_SCREENS, SCREEN_SEEN] as [string[], string]);
    context.on("weberror", (error) => problem(`Uncaught: ${error.error().stack ?? error.error().message}`));
    context.on("console", (message) => {
      // A request that failed has its own line below, with its address.
      if (message.type() === "error" && !message.text().startsWith("Failed to load resource")) problem(`Console: ${message.text()}`);
    });
    context.on("response", (response) => {
      const status = response.status();
      const missingFile = status >= 400 && ["script", "stylesheet"].includes(response.request().resourceType());
      if (status >= 500 || missingFile) problem(`${status} for ${what(response.request())}`);
    });

    await bridgeRealtime(context);

    // Nothing leaves this computer. The CDN has no files here, so every picture is one pixel.
    const picture = { contentType: "image/png", body: PIXEL };
    await context.route((url) => url.pathname === "/_next/image", (route) => route.fulfill(picture));
    await context.route(
      (url) => /^https?:$/.test(url.protocol) && !isLocal(url),
      (route) => {
        if (route.request().url().startsWith(CDN_URL)) return route.fulfill(picture);
        problem(`Asked another host: ${what(route.request())}`);
        return route.abort();
      },
    );
  }

  /** What a server wrote since the test began, as far as it is an error. */
  #serverErrors(): string[] {
    return [...this.#logs].flatMap(([name, from]) => {
      if (!existsSync(logOf(name))) return [];
      const lines = readFileSync(logOf(name)).subarray(from).toString().split("\n");
      return lines.filter((line) => /^\s*⨯|Error\b.*:/.test(line)).map((line) => `${name}: ${line.trim()}`);
    });
  }

  problems(): string[] {
    return [...this.#problems, ...this.#serverErrors()].filter((text) => !this.#expected.some((expected) => expected.test(text)));
  }
}
