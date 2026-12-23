import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Import-time env requirements of the transitive module graph.
process.env.REST_API_URL ??= "http://127.0.0.1:1";
process.env.NODE_API_KEY ??= "test";
const { mkdir, mkdtemp, readdir, readFile, rename, rm, symlink, unlink, writeFile } = { ...fs };
const ROOT = await mkdtemp(join(tmpdir(), "media-test-"));
process.env.OBS_CONFIG_BASE = join(ROOT, "configs");

// Runs right before media.ts changes the file system, after all its checks.
let beforeChange: (() => Promise<void>) | null = null;
const hooked =
  <A extends unknown[], R>(change: (...args: A) => Promise<R>) =>
  async (...args: A): Promise<R> => {
    const hook = beforeChange;
    beforeChange = null;
    await hook?.();
    return change(...args);
  };
mock.module("node:fs/promises", () => ({ ...fs, rename: hooked(rename), rm: hooked(rm), unlink: hooked(unlink) }));

const s3Puts: string[] = [];
mock.module("@/clients/s3", () => ({
  s3ForKey: () => ({
    send: async (cmd: { input: { Key: string } }) => {
      s3Puts.push(cmd.input.Key);
      return {};
    },
  }),
  S3_BUCKET: "test-bucket",
}));
mock.module("@/clients/streamwizard-api/instances", () => ({ updateInstance: async () => ({}) }));

const { deleteFile, getListing, renameFile, resolveDownload, uploadFile } = await import("./media");
const { isInstanceLocked, withInstanceLock } = await import("@/utils/instance-lock");

const ID = "inst-1";
const instance = { id: ID, user_id: "user-1", storage_quota_mb: 1 };
const DIR = join(ROOT, "configs", ID);
const MEDIA = join(DIR, "media");
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0];

function png(size = PNG.length): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes.set(PNG);
  return bytes;
}

const bodyOf = (content: Uint8Array | ReadableStream<Uint8Array>) => new Response(content).body!;

// A request body the test feeds by hand.
function slowBody() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({ start: (c) => void (controller = c) });
  return { body: bodyOf(stream), send: (chunk: Uint8Array) => controller.enqueue(chunk), end: () => controller.close() };
}
const tick = () => new Promise((r) => setTimeout(r, 0));
async function waitFor(condition: () => Promise<boolean>): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (await condition()) return;
    await tick();
  }
  throw new Error("condition not met");
}
const uploadsInProgress = async () => (await readdir(DIR)).filter((name) => name.startsWith(".upload-"));

beforeEach(async () => {
  s3Puts.length = 0;
  beforeChange = null;
  await rm(join(ROOT, "configs"), { recursive: true, force: true });
  await mkdir(MEDIA, { recursive: true });
});

afterAll(() => rm(ROOT, { recursive: true, force: true }));

describe("uploadFile", () => {
  test("stores the file, sends it to S3 and leaves no temp file", async () => {
    const listing = await uploadFile(instance, "logos/a.png", bodyOf(png()), null);
    expect(listing.files.map((f) => f.path)).toEqual(["logos/a.png"]);
    expect(listing.used_bytes).toBe(PNG.length);
    expect(s3Puts).toEqual(["obs-media/user-1/inst-1/logos/a.png"]);
    expect(await uploadsInProgress()).toEqual([]);
  });

  test("a body that is still arriving doesn't hold the instance lock", async () => {
    const { body, send, end } = slowBody();
    const upload = uploadFile(instance, "a.png", body, null);
    send(png());
    await waitFor(async () => (await uploadsInProgress()).length === 1);
    expect(isInstanceLocked(ID)).toBe(false);
    end();
    expect((await upload).files).toHaveLength(1);
  });

  test("an instance that stopped while the body arrived gets no file", async () => {
    const { body, send, end } = slowBody();
    const upload = uploadFile(instance, "a.png", body, null);
    send(png());
    await waitFor(async () => (await uploadsInProgress()).length === 1);
    await withInstanceLock(ID, () => rm(DIR, { recursive: true }));
    end();
    await expect(upload).rejects.toMatchObject({ status: 409 });
    expect(await readdir(join(ROOT, "configs"))).toEqual([]);
    expect(s3Puts).toEqual([]);
  });

  test("two uploads at once can't pass the quota together", async () => {
    const half = Math.floor(0.6 * 1024 * 1024);
    const results = await Promise.allSettled([
      uploadFile(instance, "a.png", bodyOf(png(half)), null),
      uploadFile(instance, "b.png", bodyOf(png(half)), null),
    ]);
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "rejected"]);
    expect(await readdir(MEDIA)).toEqual(["a.png"]);
  });

  test("replacing a file counts only its new size", async () => {
    const most = Math.floor(0.8 * 1024 * 1024);
    await uploadFile(instance, "a.png", bodyOf(png(most)), most);
    const listing = await uploadFile(instance, "a.png", bodyOf(png(most)), most);
    expect(listing.used_bytes).toBe(most);
  });

  test("gives up on a body that stops arriving", async () => {
    const { body, send } = slowBody();
    const upload = uploadFile(instance, "a.png", body, null, { stallMs: 20 });
    send(png());
    await expect(upload).rejects.toMatchObject({ status: 408 });
    expect(await uploadsInProgress()).toEqual([]);
  });

  test("refuses content that doesn't match the extension, and leaves nothing behind", async () => {
    await expect(uploadFile(instance, "a.png", bodyOf(new TextEncoder().encode("#!/bin/sh")), null)).rejects.toMatchObject({ status: 400 });
    expect(await readdir(MEDIA)).toEqual([]);
    expect(await uploadsInProgress()).toEqual([]);
  });
});

describe("resolveDownload", () => {
  test("streams the file", async () => {
    await writeFile(join(MEDIA, "a.txt"), "hello");
    const { stream, name, size } = await resolveDownload(ID, "a.txt");
    expect({ name, size, text: await new Response(stream).text() }).toEqual({ name: "a.txt", size: 5, text: "hello" });
  });

  test("a file swapped for a link before it is read isn't sent", async () => {
    await writeFile(join(MEDIA, "a.txt"), "hello");
    await writeFile(join(ROOT, "other.txt"), "other");
    const { stream } = await resolveDownload(ID, "a.txt");
    await rm(join(MEDIA, "a.txt"));
    await symlink(join(ROOT, "other.txt"), join(MEDIA, "a.txt"));
    await expect(new Response(stream).text()).rejects.toThrow();
    expect(await readFile(join(ROOT, "other.txt"), "utf8")).toBe("other");
  });
});

describe("a folder that changes while a file in it is handled", () => {
  const OTHER = join(ROOT, "other");

  beforeEach(async () => {
    await rm(OTHER, { recursive: true, force: true });
    await mkdir(OTHER);
    await writeFile(join(OTHER, "a.png"), "other");
    await mkdir(join(MEDIA, "d"));
    await writeFile(join(MEDIA, "d/a.png"), "mine");
  });

  // The folder's name points somewhere else from here on.
  const relink = async () => {
    await rename(join(MEDIA, "d"), join(MEDIA, "moved"));
    await symlink(OTHER, join(MEDIA, "d"));
  };
  const expectOtherUntouched = async () => {
    expect(await readdir(OTHER)).toEqual(["a.png"]);
    expect(await readFile(join(OTHER, "a.png"), "utf8")).toBe("other");
  };

  test("a delete removes the file it checked", async () => {
    beforeChange = relink;
    await deleteFile(instance, "d/a.png");
    await expectOtherUntouched();
    expect(await readdir(join(MEDIA, "moved"))).toEqual([]);
  });

  test("a rename moves the file it checked", async () => {
    beforeChange = relink;
    await renameFile(instance, "d/a.png", "b.png");
    await expectOtherUntouched();
    expect(await readFile(join(MEDIA, "b.png"), "utf8")).toBe("mine");
  });

  test("a rename puts the file in the folder it checked", async () => {
    await writeFile(join(MEDIA, "b.png"), "b");
    beforeChange = relink;
    await renameFile(instance, "b.png", "d/b.png");
    await expectOtherUntouched();
    expect((await readdir(join(MEDIA, "moved"))).sort()).toEqual(["a.png", "b.png"]);
  });

  test("an upload puts the file in the folder it checked", async () => {
    beforeChange = relink;
    await uploadFile(instance, "d/b.png", bodyOf(png()), null);
    await expectOtherUntouched();
    expect((await readdir(join(MEDIA, "moved"))).sort()).toEqual(["a.png", "b.png"]);
  });

  test("a linked folder is refused, and its files are not listed", async () => {
    await relink();
    await expect(deleteFile(instance, "d/a.png")).rejects.toMatchObject({ status: 400 });
    await expect(renameFile(instance, "moved/a.png", "d/b.png")).rejects.toMatchObject({ status: 400 });
    await expect(uploadFile(instance, "d/b.png", bodyOf(png()), null)).rejects.toMatchObject({ status: 400 });
    await expect(resolveDownload(ID, "d/a.png")).rejects.toMatchObject({ status: 400 });
    await expectOtherUntouched();
    expect((await getListing(instance)).files.map((f) => f.path)).toEqual(["moved/a.png"]);
  });

  test("a file that isn't there is a 404", async () => {
    await expect(deleteFile(instance, "none/a.png")).rejects.toMatchObject({ status: 404 });
    await expect(renameFile(instance, "none.png", "b.png")).rejects.toMatchObject({ status: 404 });
    await expect(resolveDownload(ID, "d/none.png")).rejects.toMatchObject({ status: 404 });
    await expect(renameFile(instance, "d/a.png", "d/a.png")).rejects.toMatchObject({ status: 409 });
  });
});
