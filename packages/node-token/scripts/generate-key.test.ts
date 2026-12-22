import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Never assert on the private key itself: a failing test would print it.

let outDir: string;
beforeAll(() => {
  outDir = mkdtempSync(join(tmpdir(), "node-token-key-"));
});
afterAll(() => rmSync(outDir, { recursive: true, force: true }));

function run(...args: string[]) {
  const { exitCode, stdout, stderr } = Bun.spawnSync([process.execPath, join(import.meta.dir, "generate-key.ts"), ...args]);
  return { exitCode, output: stdout.toString() + stderr.toString() };
}
const read = (file: string) => JSON.parse(readFileSync(join(outDir, file), "utf8"));

test("writes a pair that names its signer, and prints no private key", () => {
  const { exitCode, output } = run("rest-api", outDir);
  expect(exitCode).toBe(0);

  const signing = read("rest-api.signing.jwk");
  const [publicKey, ...rest] = read("rest-api.public.jwks").keys;
  expect(rest).toHaveLength(0);
  expect(signing.svc).toBe("rest-api");
  expect(publicKey.svc).toBe("rest-api");
  expect(signing.kid).toBe(publicKey.kid);
  expect("d" in publicKey).toBe(false);
  expect(typeof signing.d).toBe("string");
  expect(output.includes(signing.d)).toBe(false);
  expect(statSync(join(outDir, "rest-api.signing.jwk")).mode & 0o777).toBe(0o600);
});

test("a second signer in the same folder keeps the first one's files", () => {
  const { kid } = read("rest-api.public.jwks").keys[0];
  expect(run("web-admin", outDir).exitCode).toBe(0);
  expect(readdirSync(outDir)).toHaveLength(4);
  expect(read("rest-api.public.jwks").keys[0].kid).toBe(kid);
});

test("refuses an unknown signer and a missing folder", () => {
  expect(run("web-overlay", outDir).exitCode).toBe(1);
  expect(run("web-admin").exitCode).toBe(1);
  expect(readdirSync(outDir)).toHaveLength(4);
});
