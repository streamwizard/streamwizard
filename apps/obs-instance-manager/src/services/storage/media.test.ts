import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Import-time env requirements of the transitive module graph.
process.env.REST_API_URL ??= "http://127.0.0.1:1";
process.env.NODE_API_KEY ??= "test";
const ROOT = await mkdtemp(join(tmpdir(), "media-test-"));
process.env.OBS_CONFIG_BASE = join(ROOT, "configs");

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

const { resolveDownload, uploadFile } = await import("./media");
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
