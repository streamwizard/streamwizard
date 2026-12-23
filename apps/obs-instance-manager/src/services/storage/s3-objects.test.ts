import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { S3Client } from "@aws-sdk/client-s3";

// The real S3 client against a real socket: how a download ends depends on the
// HTTP stack, which a fake client would leave out.

const KEY = "obs-configs/u/i/file";
let content = new Uint8Array(0);
// Closes the connection after this many bytes of the body.
let cutAfter: number | null = null;
let end: (socket: Socket) => void = (socket) => socket.destroy();

const server = createServer((socket) => {
  socket.on("error", () => {});
  socket.once("data", () => {
    socket.write(`HTTP/1.1 200 OK\r\nContent-Length: ${content.byteLength}\r\nETag: "x"\r\nConnection: close\r\n\r\n`);
    if (cutAfter === null) socket.end(content);
    else socket.write(content.subarray(0, cutAfter), () => setTimeout(() => end(socket), 20));
  });
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
if (!address || typeof address === "string") throw new Error("no port");

const client = new S3Client({
  endpoint: `http://127.0.0.1:${address.port}`,
  region: "auto",
  forcePathStyle: true,
  credentials: { accessKeyId: "a", secretAccessKey: "b" },
  maxAttempts: 1,
});
mock.module("@/clients/s3", () => ({ s3ForKey: () => client, S3_BUCKET: "b" }));
const { downloadToFile } = await import("./s3-objects");

const DIR = await mkdtemp(join(tmpdir(), "s3-objects-test-"));
const target = join(DIR, "sub", "file");

beforeEach(async () => {
  cutAfter = null;
  end = (socket) => socket.destroy();
  await rm(join(DIR, "sub"), { recursive: true, force: true });
});
afterAll(async () => {
  client.destroy();
  server.close();
  await rm(DIR, { recursive: true, force: true });
});

function bytes(size: number): Uint8Array<ArrayBuffer> {
  return Uint8Array.from({ length: size }, (_, i) => (i * 7) % 251);
}

for (const size of [0, 10, 5_000_000]) {
  test(`downloads an object of ${size} bytes`, async () => {
    content = bytes(size);
    expect(await downloadToFile(KEY, target)).toBe(true);
    expect(Buffer.from(await Bun.file(target).arrayBuffer()).equals(Buffer.from(content))).toBe(true);
    expect(await readdir(join(DIR, "sub"))).toEqual(["file"]);
  });
}

for (const [how, close] of [
  ["closed", (socket: Socket) => socket.end()],
  ["reset", (socket: Socket) => socket.resetAndDestroy()],
] as const) {
  for (const size of [1000, 5_000_000]) {
    test(`a connection ${how} halfway an object of ${size} bytes: rejects and leaves no file`, async () => {
      content = bytes(size);
      cutAfter = size / 2;
      end = close;
      await expect(downloadToFile(KEY, target)).rejects.toThrow();
      expect(await readdir(join(DIR, "sub"))).toEqual([]);
    });
  }
}
