import { afterAll, beforeEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rename, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openContainedDir } from "./contained-dir";

const ROOT = await mkdtemp(join(tmpdir(), "contained-dir-test-"));
const BASE = join(ROOT, "media");
const OUTSIDE = join(ROOT, "elsewhere");

beforeEach(async () => {
  await rm(BASE, { recursive: true, force: true });
  await rm(OUTSIDE, { recursive: true, force: true });
  await mkdir(join(BASE, "a", "b"), { recursive: true });
  await mkdir(OUTSIDE);
  await writeFile(join(BASE, "a/b/x.txt"), "ours");
  await writeFile(join(OUTSIDE, "x.txt"), "not ours");
});

afterAll(() => rm(ROOT, { recursive: true, force: true }));

test("reaches the files of the folder, the base itself included", async () => {
  await using base = await openContainedDir(BASE, "");
  expect(await readdir(base.path)).toEqual(["a"]);
  await using dir = await openContainedDir(BASE, "a/b");
  expect(await Bun.file(dir.at("x.txt")).text()).toBe("ours");
});

test("creates missing folders only when asked", async () => {
  await expect(openContainedDir(BASE, "new/deep")).rejects.toMatchObject({ code: "ENOENT" });
  expect(existsSync(join(BASE, "new"))).toBe(false);

  await using dir = await openContainedDir(BASE, "new/deep", { create: true });
  await writeFile(dir.at("y.txt"), "y");
  expect(await readdir(join(BASE, "new/deep"))).toEqual(["y.txt"]);
});

test("refuses a link or a file in place of any folder", async () => {
  await symlink(OUTSIDE, join(BASE, "link"));
  await symlink(ROOT, join(BASE, "up"));
  for (const rel of ["link", "up/elsewhere", "link/new", "a/b/x.txt"]) {
    await expect(openContainedDir(BASE, rel, { create: true })).rejects.toMatchObject({ code: "ENOTDIR" });
  }
  expect(await readdir(OUTSIDE)).toEqual(["x.txt"]);
});

test("stays the folder it opened when the name points elsewhere later", async () => {
  await using dir = await openContainedDir(BASE, "a/b");
  await rename(join(BASE, "a/b"), join(BASE, "a/old"));
  await symlink(OUTSIDE, join(BASE, "a/b"));
  await unlink(dir.at("x.txt"));
  expect(await readdir(join(BASE, "a/old"))).toEqual([]);
  expect(await readdir(OUTSIDE)).toEqual(["x.txt"]);
});
