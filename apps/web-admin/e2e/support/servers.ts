import { spawn } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { ADMIN_URL, API_URL, ROOT, RUN_DIR, SITE_URL, adminEnv, restApiEnv, siteEnv } from "./env";

const START_TIMEOUT_MS = 60_000;
const STOP_TIMEOUT_MS = 10_000;

export const SERVERS = ["site", "admin", "admin-deploy", "rest-api"] as const;
export type ServerName = (typeof SERVERS)[number];

export const logOf = (name: ServerName) => path.join(RUN_DIR, "logs", `${name}.log`);

export interface Server {
  stop: () => Promise<void>;
}

interface StartOptions {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** Answers 200 once the server is ready. */
  health: string;
}

const answers = (url: string) =>
  fetch(url, { signal: AbortSignal.timeout(2_000) }).then(
    (response) => response.ok,
    () => false,
  );

async function start(name: ServerName, { command, args, cwd, env, health }: StartOptions): Promise<Server> {
  if (await answers(health)) throw new Error(`Something already runs on ${new URL(health).origin}. Stop it first.`);
  mkdirSync(path.dirname(logOf(name)), { recursive: true });
  const log = createWriteStream(logOf(name), { flags: "a" });
  const child = spawn(command, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.pipe(log, { end: false });
  child.stderr.pipe(log, { end: false });
  let ended = false;
  const exited = new Promise<void>((resolve) => {
    child.once("error", () => resolve());
    child.once("exit", () => resolve());
  }).then(() => {
    ended = true;
  });

  const stop = async () => {
    if (ended) return;
    child.kill("SIGTERM");
    const force = setTimeout(() => child.kill("SIGKILL"), STOP_TIMEOUT_MS);
    await exited;
    clearTimeout(force);
  };

  const deadline = Date.now() + START_TIMEOUT_MS;
  while (!(await answers(health))) {
    if (ended || Date.now() > deadline) {
      await stop();
      throw new Error(`${name} didn't start:\n${readFileSync(logOf(name), "utf8").slice(-2_000)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return { stop };
}

function startNext(name: ServerName, app: string, build: string, url: string, env: NodeJS.ProcessEnv): Promise<Server> {
  const cwd = path.join(RUN_DIR, build, "apps", app);
  if (!existsSync(cwd)) throw new Error(`There is no build "${build}" yet. Make it with \`bun e2e:build${build === "admin-next" ? " --deploy" : ""}\`.`);
  // Pages the last run cached.
  rmSync(path.join(cwd, ".next/cache"), { recursive: true, force: true });
  return start(name, {
    command: "node",
    args: ["server.js"],
    cwd,
    env: { ...env, PORT: new URL(url).port, HOSTNAME: "127.0.0.1" },
    health: `${url}/api/health`,
  });
}

export const startSite = () => startNext("site", "web-streamwizard", "site", SITE_URL, siteEnv());

export const startAdmin = (options: { name?: ServerName; build?: "admin" | "admin-next"; url?: string } = {}) =>
  startNext(options.name ?? "admin", "web-admin", options.build ?? "admin", options.url ?? ADMIN_URL, adminEnv());

/** Its scheduler looks for posts that are due ten seconds after the start, and every 30 seconds after that. */
export const startRestApi = () =>
  start("rest-api", {
    command: "bun",
    args: ["--preload", path.join(ROOT, "apps/rest-api/src/sentry.ts"), path.join(ROOT, "apps/rest-api/src/index.ts")],
    // Not in the app's folder: Bun would read the .env there.
    cwd: RUN_DIR,
    env: restApiEnv(),
    health: `${API_URL}/health`,
  });
