import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openContained, streamContained } from "./contained-file";

const ROOT = await mkdtemp(join(tmpdir(), "contained-file-test-"));
const BASE = join(ROOT, "instance", "obs-studio");
const OUTSIDE = join(ROOT, "elsewhere");

const readAll = (stream: ReadableStream<Uint8Array>) => new Response(stream).text();

beforeEach(async () => {
  await rm(BASE, { recursive: true, force: true });
  await rm(OUTSIDE, { recursive: true, force: true });
  await mkdir(join(BASE, "basic", "scenes"), { recursive: true });
  await mkdir(OUTSIDE, { recursive: true });
  await writeFile(join(BASE, "basic/scenes/Main.json"), "scene");
  await writeFile(join(OUTSIDE, "Main.json"), "not ours");
});

afterAll(() => rm(ROOT, { recursive: true, force: true }));

describe("openContained", () => {
  test("reads a file under the base, more than once", async () => {
    const file = await openContained(BASE, "basic/scenes/Main.json");
    expect(file.size).toBe(5);
    expect(await readAll(file.stream())).toBe("scene");
    expect(await readAll(file.stream())).toBe("scene");
    await file.close();
  });

  test("reads a file larger than one chunk whole", async () => {
    const big = crypto.getRandomValues(new Uint8Array(60_000));
    const content = Buffer.concat([big, big, big, big, big]);
    await writeFile(join(BASE, "big.bin"), content);
    const file = await openContained(BASE, "big.bin");
    const read = Buffer.from(await new Response(file.stream()).arrayBuffer());
    expect(read.equals(content)).toBe(true);
    await file.close();
  });

  test("refuses a link in place of the file", async () => {
    await rm(join(BASE, "basic/scenes/Main.json"));
    await symlink(join(OUTSIDE, "Main.json"), join(BASE, "basic/scenes/Main.json"));
    await expect(openContained(BASE, "basic/scenes/Main.json")).rejects.toThrow();
  });

  test("refuses a file behind a linked folder", async () => {
    await rm(join(BASE, "basic/scenes"), { recursive: true });
    await symlink(OUTSIDE, join(BASE, "basic/scenes"));
    await expect(openContained(BASE, "basic/scenes/Main.json")).rejects.toThrow("not a file inside");
  });

  test("refuses a folder and a path that leads out", async () => {
    await expect(openContained(BASE, "basic/scenes")).rejects.toThrow();
    await expect(openContained(BASE, "../../elsewhere/Main.json")).rejects.toThrow("not a file inside");
  });

  test("works when the base itself is reached through a link", async () => {
    await symlink(join(ROOT, "instance"), join(ROOT, "linked")).catch(() => {});
    const file = await openContained(join(ROOT, "linked", "obs-studio"), "basic/scenes/Main.json");
    expect(await readAll(file.stream())).toBe("scene");
    await file.close();
  });

  test("keeps reading the file it opened when the name points elsewhere later", async () => {
    const file = await openContained(BASE, "basic/scenes/Main.json");
    await rename(join(BASE, "basic/scenes"), join(BASE, "basic/old"));
    await symlink(OUTSIDE, join(BASE, "basic/scenes"));
    expect(await readAll(file.stream())).toBe("scene");
    await file.close();
  });
});

describe("streamContained", () => {
  test("streams the file", async () => {
    expect(await readAll(streamContained(BASE, "basic/scenes/Main.json"))).toBe("scene");
  });

  test("fails instead of sending a file outside the base", async () => {
    await rm(join(BASE, "basic/scenes"), { recursive: true });
    await symlink(OUTSIDE, join(BASE, "basic/scenes"));
    await expect(readAll(streamContained(BASE, "basic/scenes/Main.json"))).rejects.toThrow("not a file inside");
  });
});
