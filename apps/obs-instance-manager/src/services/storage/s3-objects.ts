import {
  CopyObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import { createWriteStream } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { s3ForKey, S3_BUCKET } from "@/clients/s3";
import type { ContainedFile } from "@/services/storage/contained-file";

// Object-level helpers shared by the config/media sync (obs-config/) and the
// plugin mirror (plugins.ts). Everything here streams: files are never held in
// memory whole, except small ones where a single buffered PUT is cheaper.
//
// Each call signs with the credentials that cover its key (clients/s3.ts): an
// instance's own folders, or the read-only shared ones.

export interface S3ObjectInfo {
  key: string;
  etag: string;
  size: number;
}

// Files at or below this go up in one buffered PutObject; larger ones stream as
// a multipart upload of MULTIPART_PART_BYTES parts, MULTIPART_QUEUE at a time,
// so a 2GB media file costs ~16MB of memory instead of 2GB.
const SINGLE_PUT_MAX_BYTES = 8 * 1024 * 1024;
const MULTIPART_PART_BYTES = 8 * 1024 * 1024;
const MULTIPART_QUEUE = 2;

// DeleteObjects accepts at most 1000 keys per request.
const DELETE_BATCH = 1000;

export async function listObjects(prefix: string): Promise<S3ObjectInfo[]> {
  const objects: S3ObjectInfo[] = [];
  let continuationToken: string | undefined;

  do {
    const res = await s3ForKey(prefix).send(
      new ListObjectsV2Command({
        Bucket: S3_BUCKET,
        Prefix: prefix,
        ContinuationToken: continuationToken,
      })
    );
    for (const obj of res.Contents ?? []) {
      if (obj.Key) objects.push({ key: obj.Key, etag: obj.ETag ?? "", size: obj.Size ?? 0 });
    }
    continuationToken = res.IsTruncated ? res.NextContinuationToken : undefined;
  } while (continuationToken);

  return objects;
}

// Streams an object to localPath via a temp file + rename, so the target is
// replaced with a new inode rather than truncated in place -- a running OBS
// may have the old file mmapped (plugin .so files) or open. Returns false if
// the object had no body, throws when the body ends early.
export async function downloadToFile(key: string, localPath: string): Promise<boolean> {
  const res = await s3ForKey(key).send(new GetObjectCommand({ Bucket: S3_BUCKET, Key: key }));
  if (!res.Body) return false;
  // Always the case outside a browser; the SDK's type covers both.
  if (!(res.Body instanceof Readable)) throw new Error(`S3 body of ${key} is not a Node stream`);

  await mkdir(dirname(localPath), { recursive: true });
  // Not named after the target: a name may already be as long as is allowed.
  const tmp = join(dirname(localPath), `.sync-${crypto.randomUUID()}.tmp`);
  try {
    // Not Bun.write with a Response: Bun 1.3 never finishes that for an HTTP body.
    const file = createWriteStream(tmp, { flags: "wx" });
    await pipeline(res.Body, file);
    if (res.ContentLength !== undefined && file.bytesWritten !== res.ContentLength) {
      throw new Error(`S3 sent ${file.bytesWritten} of ${res.ContentLength} bytes of ${key}`);
    }
    await rename(tmp, localPath);
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
  return true;
}

// Takes an opened file, not a path: the content sent is that of the file the
// caller checked (and hashed).
export async function uploadFile(key: string, file: ContainedFile): Promise<void> {
  if (file.size <= SINGLE_PUT_MAX_BYTES) {
    await s3ForKey(key).send(
      new PutObjectCommand({
        Bucket: S3_BUCKET,
        Key: key,
        Body: new Uint8Array(await new Response(file.stream()).arrayBuffer()),
      })
    );
    return;
  }

  await new Upload({
    client: s3ForKey(key),
    params: { Bucket: S3_BUCKET, Key: key, Body: file.stream() },
    partSize: MULTIPART_PART_BYTES,
    queueSize: MULTIPART_QUEUE,
  }).done();
}

// Server-side copy, so a media rename doesn't re-upload the file. Both keys
// are in the same instance's folder, so one set of credentials covers them.
export async function copyObject(fromKey: string, toKey: string): Promise<void> {
  const source = `${S3_BUCKET}/${fromKey}`.split("/").map(encodeURIComponent).join("/");
  await s3ForKey(toKey).send(new CopyObjectCommand({ Bucket: S3_BUCKET, Key: toKey, CopySource: source }));
}

// Batched delete. Returns the keys that were actually deleted; per-key
// failures are left out (callers keep tracking them and retry next time).
// A failed request for a whole batch throws. Keys are grouped by the
// credentials that cover them, so each request signs with the right set.
export async function deleteKeys(keys: string[]): Promise<string[]> {
  const byClient = new Map<ReturnType<typeof s3ForKey>, string[]>();
  for (const key of keys) {
    const client = s3ForKey(key);
    const group = byClient.get(client);
    if (group) group.push(key);
    else byClient.set(client, [key]);
  }

  const deleted: string[] = [];
  for (const [client, group] of byClient) {
    for (let i = 0; i < group.length; i += DELETE_BATCH) {
      const batch = group.slice(i, i + DELETE_BATCH);
      const res = await client.send(
        new DeleteObjectsCommand({
          Bucket: S3_BUCKET,
          Delete: { Objects: batch.map((Key) => ({ Key })), Quiet: true },
        })
      );
      const failed = new Set((res.Errors ?? []).map((e) => e.Key));
      deleted.push(...batch.filter((k) => !failed.has(k)));
    }
  }
  return deleted;
}
