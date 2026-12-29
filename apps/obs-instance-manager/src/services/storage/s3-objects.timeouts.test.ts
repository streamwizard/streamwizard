import { afterAll, afterEach, beforeEach, expect, mock, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { StorageRequestHandler } from "@/clients/s3-timeouts";
import type { ContainedFile } from "@/services/storage/contained-file";

// Storage that keeps the connection open and stops, against the real S3 client
// and a real socket: whether a timeout fires depends on Bun's HTTP stack.

const IDLE_MS = 400;
/** A timeout that works fires long before this. */
const GIVES_UP_WITHIN_MS = 3000;
const KEY = "obs-configs/u/i/file";

let onConnection: (socket: Socket) => void = () => {};
const open = new Set<Socket>();
let connections = 0;
const server = createServer((socket) => {
  connections++;
  open.add(socket);
  socket.on("error", () => {});
  socket.on("close", () => open.delete(socket));
  onConnection(socket);
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
if (!address || typeof address === "string") throw new Error("no port");

const newClient = () =>
  new S3Client({
    endpoint: `http://127.0.0.1:${address.port}`,
    region: "auto",
    forcePathStyle: true,
    credentials: { accessKeyId: "a", secretAccessKey: "b" },
    maxAttempts: 1,
    requestHandler: new StorageRequestHandler({ connectMs: IDLE_MS, idleMs: IDLE_MS }),
  });
let client = newClient();
mock.module("@/clients/s3", () => ({ s3ForKey: () => client, S3_BUCKET: "b" }));
const { downloadToFile, listObjects, uploadFile } = await import("./s3-objects");

const DIR = await mkdtemp(join(tmpdir(), "s3-timeouts-test-"));
const target = join(DIR, "file");

beforeEach(async () => {
  connections = 0;
  // Its connections end with the test.
  client = newClient();
  await Bun.write(target, "the good one");
});
afterEach(() => {
  client.destroy();
  for (const socket of open) socket.destroy();
});
afterAll(async () => {
  server.close();
  await rm(DIR, { recursive: true, force: true });
});

const head = (size: number, extra = "") => `HTTP/1.1 200 OK\r\nContent-Length: ${size}\r\nETag: "x"\r\n${extra}\r\n`;
const CRC32 = "x-amz-checksum-crc32: AAAAAA==\r\n";

/** Answers each request with `size` bytes in total, of which it sends `pieces` with a pause in between. */
function sends(size: number, pieces: string[], pauseMs = 0, extra = ""): (socket: Socket) => void {
  return (socket) =>
    socket.on("data", async () => {
      socket.write(head(size, extra));
      for (const piece of pieces) {
        socket.write(piece);
        await Bun.sleep(pauseMs);
      }
    });
}

async function expectGivesUp(work: Promise<unknown>): Promise<void> {
  const outcome = await Promise.race([
    work.then(() => "done", (err: Error) => err.name),
    Bun.sleep(GIVES_UP_WITHIN_MS).then(() => "still waiting"),
  ]);
  expect(outcome).toBe("TimeoutError");
}

const silent: [string, (socket: Socket) => void][] = [
  ["never answers", () => {}],
  ["goes silent after the headers", sends(100, [])],
  ["goes silent halfway", sends(100, ["x".repeat(50)])],
  ["goes silent halfway an object with a checksum", sends(100, ["x".repeat(50)], 0, CRC32)],
];
for (const [what, behaviour] of silent) {
  test(`a download from storage that ${what} fails and leaves the old file`, async () => {
    onConnection = behaviour;
    await expectGivesUp(downloadToFile(KEY, target));
    expect(await Bun.file(target).text()).toBe("the good one");
    expect(await readdir(DIR)).toEqual(["file"]);
  });

  test(`a listing from storage that ${what} fails`, async () => {
    onConnection = behaviour;
    await expectGivesUp(listObjects("plugins/"));
  });
}

test("a slow download that keeps moving takes as long as it needs", async () => {
  const pieces = Array.from({ length: 10 }, (_, i) => String(i).repeat(10));
  onConnection = sends(100, pieces, IDLE_MS / 4);
  const start = performance.now();
  expect(await downloadToFile(KEY, target)).toBe(true);
  expect(performance.now() - start).toBeGreaterThan(IDLE_MS * 1.5);
  expect(await Bun.file(target).text()).toBe(pieces.join(""));
});

test("downloads one after the other share a connection", async () => {
  onConnection = sends(5, ["hello"]);
  for (let i = 0; i < 3; i++) await downloadToFile(KEY, target);
  expect(connections).toBe(1);
});

function file(content: Uint8Array<ArrayBuffer>): ContainedFile {
  return {
    size: content.byteLength,
    mtimeMs: 0,
    read: async () => content,
    stream: () => new Blob([content]).stream(),
    close: async () => {},
  };
}

const MB = 1024 * 1024;
const bytes = Uint8Array.from({ length: 8 * MB }, (_, i) => (i * 7) % 251);

test("an upload to storage that stops reading fails", async () => {
  onConnection = (socket) => {
    socket.on("data", () => {
      socket.write("HTTP/1.1 100 Continue\r\n\r\n");
      socket.pause();
    });
  };
  await expectGivesUp(uploadFile(KEY, file(bytes)));
});

test("a slow upload that keeps moving takes as long as it needs, and arrives whole", async () => {
  // Far more than the system holds in its own buffers, so the pace of the
  // server is what the client sees.
  const large = Buffer.alloc(64 * MB, bytes);
  const received: Buffer[] = [];
  let size = 0;
  let headers = 0;
  onConnection = (socket) => {
    socket.on("data", (data: Buffer) => {
      if (headers === 0) {
        headers = data.indexOf("\r\n\r\n") + 4;
        socket.write("HTTP/1.1 100 Continue\r\n\r\n");
      }
      received.push(data);
      size += data.byteLength;
      if (size - headers >= large.byteLength) return void socket.write(head(0));
      socket.pause();
      setTimeout(() => socket.resume(), 10);
    });
  };
  const start = performance.now();
  await client.send(new PutObjectCommand({ Bucket: "b", Key: KEY, Body: large }));
  expect(performance.now() - start).toBeGreaterThan(IDLE_MS * 1.5);
  expect(Buffer.concat(received).subarray(headers).equals(large)).toBe(true);
});
