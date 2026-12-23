import { afterAll, beforeEach, mock } from "bun:test";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";

// An in-memory bucket behind a fake S3 client and a temp config dir, shared by
// the obs-config tests. Import it before ./obs-config is loaded.

export const CONFIG_BASE = await mkdtemp(join(tmpdir(), "obs-config-test-"));
process.env.OBS_CONFIG_BASE = CONFIG_BASE;

export const USER = "user-1";
export const ID = "inst-1";
export const OVERLAY = `obs-configs/${USER}/${ID}/`;
export const MEDIA = `obs-media/${USER}/${ID}/`;
export const TEMPLATE = "obs-templates/default/";
export const cfgDir = join(CONFIG_BASE, ID, "obs-studio");
export const mediaDir = join(CONFIG_BASE, ID, "media");

export const bucket = new Map<string, Uint8Array>();
// The mutating calls, so tests can assert exactly what a push sent.
export const ops = { put: [] as string[], deleted: [] as string[], copy: [] as string[] };

// What S3 gets wrong, per test.
interface Faults {
  failPut: ((key: string) => boolean) | null;
  failList: ((prefix: string) => boolean) | null;
  failGet: ((key: string) => boolean) | null;
  noBody: ((key: string) => boolean) | null;
  holdGet: ((key: string) => Promise<void>) | null;
}
const healthy: Faults = { failPut: null, failList: null, failGet: null, noBody: null, holdGet: null };
export const s3: Faults = { ...healthy };

const send = async (cmd: { constructor: { name: string }; input: any }) => {
  const input = cmd.input;
  switch (cmd.constructor.name) {
    case "ListObjectsV2Command": {
      if (s3.failList?.(input.Prefix)) throw new Error("list failed");
      const Contents = [...bucket.keys()]
        .filter((k) => k.startsWith(input.Prefix))
        .map((Key) => ({ Key, ETag: `"${Key}"`, Size: bucket.get(Key)!.byteLength }));
      return { Contents, IsTruncated: false };
    }
    case "GetObjectCommand": {
      if (s3.failGet?.(input.Key)) throw new Error("get failed");
      await s3.holdGet?.(input.Key);
      const data = bucket.get(input.Key);
      if (!data) throw new Error("NoSuchKey");
      if (s3.noBody?.(input.Key)) return {};
      return { Body: Readable.from([data]), ContentLength: data.byteLength };
    }
    case "PutObjectCommand": {
      if (s3.failPut?.(input.Key)) throw new Error("put failed");
      bucket.set(input.Key, new Uint8Array(input.Body));
      ops.put.push(input.Key);
      return {};
    }
    case "DeleteObjectsCommand": {
      for (const { Key } of input.Delete.Objects) {
        bucket.delete(Key);
        ops.deleted.push(Key);
      }
      return { Errors: [] };
    }
    case "CopyObjectCommand": {
      const from = decodeURIComponent(input.CopySource).slice("test-bucket/".length);
      const data = bucket.get(from);
      if (!data) throw new Error("NoSuchKey");
      bucket.set(input.Key, data);
      ops.copy.push(`${from}->${input.Key}`);
      return {};
    }
  }
  throw new Error(`unexpected command ${cmd.constructor.name}`);
};

mock.module("@/clients/s3", () => ({ s3ForKey: () => ({ send }), S3_BUCKET: "test-bucket" }));

export const enc = (s: string) => new TextEncoder().encode(s);
export const text = (k: string) => new TextDecoder().decode(bucket.get(k));

export async function writeLocal(path: string, content: string) {
  await mkdir(dirname(path), { recursive: true });
  await Bun.write(path, content);
}

export function resetOps() {
  ops.put.length = 0;
  ops.deleted.length = 0;
  ops.copy.length = 0;
}

beforeEach(async () => {
  bucket.clear();
  resetOps();
  Object.assign(s3, healthy);
  await rm(CONFIG_BASE, { recursive: true, force: true });
  await mkdir(CONFIG_BASE);
});

afterAll(() => rm(CONFIG_BASE, { recursive: true, force: true }));
