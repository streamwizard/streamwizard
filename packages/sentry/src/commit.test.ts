import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readCommit } from "./commit";

const folder = mkdtempSync(join(tmpdir(), "commit-"));
afterAll(() => rmSync(folder, { recursive: true }));

function fileWith(text: string): string {
  const file = join(folder, "commit");
  writeFileSync(file, text);
  return file;
}

describe("readCommit", () => {
  test("reads the commit the image build wrote", () => {
    const sha = "1664447f51b22c31f81abf33b41f85c77529b886";
    expect(readCommit(fileWith(`${sha}\n`))).toBe(sha);
  });

  test("says unknown without a file, or when it holds no commit", () => {
    expect(readCommit(join(folder, "nothing"))).toBe("unknown");
    expect(readCommit(fileWith("unknown\n"))).toBe("unknown");
    expect(readCommit(fileWith(""))).toBe("unknown");
  });
});
