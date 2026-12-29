import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

// Server-only S3 wrapper. R2 speaks the S3 API at
// https://{accountId}.r2.cloudflarestorage.com with region "auto"; any other
// S3-compatible store (the Cloud OBS MinIO) passes its own endpoint.

export type R2Config = {
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
} & (
  | { accountId: string }
  /** MinIO and other S3 stores. They usually need path-style URLs. */
  | { endpoint: string; region: string; forcePathStyle?: boolean }
);

export interface R2ObjectInfo {
  key: string;
  size: number;
  lastModified?: Date;
}

export class R2Storage {
  private client: S3Client;
  private bucket: string;

  constructor(config: R2Config) {
    this.bucket = config.bucket;
    this.client = new S3Client({
      ...("accountId" in config
        ? { region: "auto", endpoint: `https://${config.accountId}.r2.cloudflarestorage.com` }
        : { region: config.region, endpoint: config.endpoint, forcePathStyle: config.forcePathStyle ?? true }),
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
      // SDK >=3.729 defaults to injecting CRC32 checksums, which end up baked
      // into presigned URLs (computed over an empty body) and confuse R2.
      // Cloudflare's guidance for R2 is to only send checksums when required.
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
    });
  }

  /**
   * Presigned PUT URL the browser uploads directly to. Content-Type and
   * Content-Length are both signed, so the client must send exactly the type
   * and byte count the server approved. The presigner leaves content-type out
   * of the signature by default, hence the explicit signableHeaders.
   */
  async presignPut(
    key: string,
    contentType: string,
    contentLength: number,
    expiresInSeconds = 300,
  ): Promise<string> {
    const command = new PutObjectCommand({
      Bucket: this.bucket,
      Key: key,
      ContentType: contentType,
      ContentLength: contentLength,
    });
    return getSignedUrl(this.client, command, {
      expiresIn: expiresInSeconds,
      signableHeaders: new Set(["content-type", "content-length"]),
    });
  }

  /**
   * Presigned GET URL that saves the object as `fileName` instead of showing
   * it. The browser needs no CORS for it: it just follows the link.
   */
  async presignDownload(key: string, fileName: string, expiresInSeconds = 300): Promise<string> {
    const command = new GetObjectCommand({
      Bucket: this.bucket,
      Key: key,
      ResponseContentDisposition: attachment(fileName),
    });
    return getSignedUrl(this.client, command, { expiresIn: expiresInSeconds });
  }

  /**
   * Server-side upload of a small object. `cacheControl` is what the CDN and
   * browsers get with it: leave it out for a key that can be written again.
   */
  async putObject(key: string, body: Uint8Array, contentType: string, cacheControl?: string): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
        CacheControl: cacheControl,
      }),
    );
  }

  /** Returns object metadata, or null when the object does not exist. */
  async headObject(key: string): Promise<{ size: number; contentType?: string } | null> {
    try {
      const res = await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return { size: res.ContentLength ?? 0, contentType: res.ContentType };
    } catch (err) {
      if (isNotFound(err)) return null;
      throw err;
    }
  }

  /** Reads a whole object into memory. Check its size with headObject first. */
  async getObject(key: string): Promise<Uint8Array<ArrayBuffer>> {
    const res = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    if (!res.Body) throw new Error("R2 answered without a body");
    return new Uint8Array(await res.Body.transformToByteArray());
  }

  async deleteObject(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }

  /** Lists every object under a prefix (paginates internally). */
  async listPrefix(prefix: string): Promise<R2ObjectInfo[]> {
    const objects: R2ObjectInfo[] = [];
    let continuationToken: string | undefined;
    do {
      const res = await this.client.send(
        new ListObjectsV2Command({
          Bucket: this.bucket,
          Prefix: prefix,
          ContinuationToken: continuationToken,
        }),
      );
      for (const obj of res.Contents ?? []) {
        if (obj.Key) objects.push({ key: obj.Key, size: obj.Size ?? 0, lastModified: obj.LastModified });
      }
      continuationToken = res.IsTruncated ? res.NextContinuationToken : undefined;
    } while (continuationToken);
    return objects;
  }

  /** The "folders" directly under a prefix (S3 common prefixes with a "/"
   *  delimiter), each ending in "/". Paginates internally. */
  async listFolders(prefix: string): Promise<string[]> {
    const folders: string[] = [];
    let continuationToken: string | undefined;
    do {
      const res = await this.client.send(
        new ListObjectsV2Command({
          Bucket: this.bucket,
          Prefix: prefix,
          Delimiter: "/",
          ContinuationToken: continuationToken,
        }),
      );
      for (const p of res.CommonPrefixes ?? []) {
        if (p.Prefix) folders.push(p.Prefix);
      }
      continuationToken = res.IsTruncated ? res.NextContinuationToken : undefined;
    } while (continuationToken);
    return folders;
  }

  /** Deletes every object under a prefix. Returns how many were removed. */
  async deletePrefix(prefix: string): Promise<number> {
    const objects = await this.listPrefix(prefix);
    for (const obj of objects) await this.deleteObject(obj.key);
    return objects.length;
  }
}

/** Any file name in a header: a plain one for old browsers, and the exact one encoded. */
function attachment(fileName: string): string {
  const plain = fileName.replace(/[^A-Za-z0-9._-]/g, "_");
  const exact = encodeURIComponent(fileName).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${plain}"; filename*=UTF-8''${exact}`;
}

function isNotFound(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    (("name" in err && (err as { name: string }).name === "NotFound") ||
      ("$metadata" in err &&
        (err as { $metadata: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404))
  );
}
