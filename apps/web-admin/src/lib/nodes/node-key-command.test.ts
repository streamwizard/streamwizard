import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "crypto";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import { generateNodeKey, replaceKeyCommand } from "./node-key-command";

// The commands run for real, in a folder of their own: `sudo` runs what it is
// given and `docker` writes down how it was called.

let node: string;
let bin: string;

beforeEach(() => {
  node = mkdtempSync(path.join(tmpdir(), "node-key-"));
  bin = mkdtempSync(path.join(tmpdir(), "node-key-bin-"));
  writeFileSync(path.join(bin, "sudo"), '#!/bin/bash\n[ "$1" = -u ] && shift 2\necho "$*" >> "$LOG/sudo.log"\nexec "$@"\n');
  writeFileSync(path.join(bin, "docker"), '#!/bin/bash\necho "$*" >> "$LOG/docker.log"\n');
  for (const name of ["sudo", "docker"]) chmodSync(path.join(bin, name), 0o755);
});
afterEach(() => {
  for (const dir of [node, bin]) rmSync(dir, { recursive: true, force: true });
});

function run(command: string) {
  const { exitCode, stderr } = Bun.spawnSync(["bash", "-c", command.replaceAll("/opt/obs-instance-manager", node)], {
    cwd: node,
    env: { PATH: `${bin}:${process.env.PATH}`, LOG: bin },
  });
  return { exitCode, stderr: stderr.toString() };
}
const log = (name: string) => readFileSync(path.join(bin, `${name}.log`), "utf8");

test.each([
  ["obs", "compose up -d --no-deps --force-recreate api\n"],
  ["ingest", "compose up -d\n"],
] as const)("the command for an %s node changes the key in .env, and nothing else there", (kind, restart) => {
  const env = path.join(node, ".env");
  writeFileSync(path.join(node, "docker-compose.yml"), "");
  // No line end after the last line, as an editor may leave it.
  writeFileSync(env, "REST_API_URL=https://api.test\nNODE_API_KEY=old\nOLD_NODE_API_KEY=x\nTAILSCALE_IP=100.64.0.9");
  chmodSync(env, 0o600);
  const { key } = generateNodeKey();

  expect(run(replaceKeyCommand(kind, key))).toEqual({ exitCode: 0, stderr: "" });
  expect(readFileSync(env, "utf8")).toBe(
    `REST_API_URL=https://api.test\nOLD_NODE_API_KEY=x\nTAILSCALE_IP=100.64.0.9\nNODE_API_KEY=${key}\n`,
  );
  expect(statSync(env).mode & 0o777).toBe(0o600);
  expect(existsSync(`${env}.new`)).toBe(false);
  expect(log("docker")).toBe(restart);
  expect(log("sudo")).not.toContain(key);
});

test("in another folder it changes nothing and says where to run it", () => {
  const { exitCode, stderr } = run(replaceKeyCommand("ingest", "k"));
  expect(exitCode).toBe(1);
  expect(stderr.trim().split("\n").at(-1)).toBe("Run this in the folder with docker-compose.yml and .env.");
  expect(existsSync(path.join(node, ".env"))).toBe(false);
  expect(() => log("docker")).toThrow();
});

test("a key comes with the hash rest-api looks it up by", () => {
  const { key, keyHash } = generateNodeKey();
  expect(key).toMatch(/^[0-9a-f]{64}$/);
  expect(keyHash).toBe(createHash("sha256").update(key).digest("hex"));
});
