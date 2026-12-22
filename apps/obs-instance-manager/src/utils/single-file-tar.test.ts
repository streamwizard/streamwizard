import { test, expect } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { singleFileTar } from "./single-file-tar";

// The system tar validates the header checksum, so accepting the archive at
// all proves it; listing and extracting check every field we set.
function withTarFile(buf: Buffer, fn: (path: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), "swl-tar-"));
  try {
    const path = join(dir, "t.tar");
    writeFileSync(path, buf);
    fn(path);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function run(...args: string[]): string {
  const res = Bun.spawnSync(["tar", ...args]);
  expect(res.exitCode).toBe(0);
  return res.stdout.toString();
}

test("system tar lists one 0400 root-owned file and returns the exact bytes", () => {
  const token = "swlp_abc123-xyz";
  const buf = singleFileTar("swl-plugin-token", new TextEncoder().encode(token));
  expect(buf.length % 512).toBe(0);
  withTarFile(buf, (path) => {
    const lines = run("--numeric-owner", "-tvf", path).trim().split("\n");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^-r-------- 0\/0 +15 .* swl-plugin-token$/);
    expect(run("-xOf", path)).toBe(token);
  });
});

test("data of exactly one block gets no extra padding block", () => {
  const data = new Uint8Array(512).fill(0x61);
  const buf = singleFileTar("f", data);
  expect(buf.length).toBe(512 + 512 + 1024);
  withTarFile(buf, (path) => expect(run("-xOf", path)).toBe("a".repeat(512)));
});
