import { execFileSync } from "node:child_process";
import { cpSync, rmSync } from "node:fs";
import path from "node:path";
import { ROOT, RUN_DIR, adminEnv, siteEnv } from "./support/env";

// Builds the site and the admin like their Dockerfiles do, and puts each in
// its own folder. With --deploy also a second build of the admin, for the test
// that puts a new version live. Name apps to build only those.

const args = process.argv.slice(2);
const only = args.filter((arg) => !arg.startsWith("-"));

function build(name: string, app: string, env: NodeJS.ProcessEnv) {
  if (only.length > 0 && !only.includes(name)) return;
  const dir = path.join(ROOT, "apps", app);
  const target = path.join(RUN_DIR, name);
  const started = Date.now();
  console.log(`[e2e] building ${name}`);
  execFileSync("bun", ["run", "build"], { cwd: dir, env, stdio: "inherit" });
  rmSync(target, { recursive: true, force: true });
  cpSync(path.join(dir, ".next/standalone"), target, { recursive: true, verbatimSymlinks: true });
  cpSync(path.join(dir, ".next/static"), path.join(target, "apps", app, ".next/static"), { recursive: true });
  cpSync(path.join(dir, "public"), path.join(target, "apps", app, "public"), { recursive: true });
  console.log(`[e2e] ${name} took ${Math.round((Date.now() - started) / 1000)}s`);
}

build("site", "web-streamwizard", siteEnv());
build("admin", "web-admin", adminEnv());
if (args.includes("--deploy")) build("admin-next", "web-admin", adminEnv());
