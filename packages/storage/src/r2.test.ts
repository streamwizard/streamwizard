import { describe, expect, it } from "bun:test";
import { R2Storage } from "./r2";

const r2 = new R2Storage({ accountId: "acc", accessKeyId: "AKIATEST", secretAccessKey: "secret", bucket: "assets" });

describe("R2Storage.presignPut", () => {
  it("signs content-type and content-length so the client can't swap either", async () => {
    const url = new URL(await r2.presignPut("assets/u/a/file.png", "image/png", 1234));
    expect(url.searchParams.get("X-Amz-SignedHeaders")).toBe("content-length;content-type;host");
  });

  it("uses the requested expiry", async () => {
    const url = new URL(await r2.presignPut("assets/u/a/file.png", "image/png", 1234, 120));
    expect(url.searchParams.get("X-Amz-Expires")).toBe("120");
  });
});

describe("R2Storage.presignDownload", () => {
  it("saves the file under the given name, whatever is in it", async () => {
    const url = new URL(await r2.presignDownload("assets/u/a/file.png", 'Größe "1"; (x).png', 60));
    expect(url.pathname).toEndWith("/assets/u/a/file.png");
    expect(url.searchParams.get("X-Amz-Expires")).toBe("60");
    expect(url.searchParams.get("response-content-disposition")).toBe(
      "attachment; filename=\"Gr__e__1____x_.png\"; filename*=UTF-8''Gr%C3%B6%C3%9Fe%20%221%22%3B%20%28x%29.png",
    );
  });
});

describe("R2Storage.getObject (S3 endpoint)", () => {
  it("returns the stored bytes", async () => {
    const stored = new Uint8Array([0, 255, 10, 13, 128]);
    const paths: string[] = [];
    const server = Bun.serve({
      port: 0,
      fetch(req) {
        paths.push(`${req.method} ${new URL(req.url).pathname}`);
        return new Response(stored, { headers: { "Content-Type": "image/png" } });
      },
    });
    try {
      const s3 = new R2Storage({
        endpoint: `http://127.0.0.1:${server.port}`,
        region: "us-east-1",
        accessKeyId: "AKIATEST",
        secretAccessKey: "secret",
        bucket: "assets",
      });
      expect(await s3.getObject("cms/a.png")).toEqual(stored);
      expect(paths).toEqual(["GET /assets/cms/a.png"]);
    } finally {
      server.stop(true);
    }
  });
});

describe("R2Storage.putObject (S3 endpoint)", () => {
  it("sends a cache lifetime only when it gets one", async () => {
    const sent: (string | null)[] = [];
    const server = Bun.serve({
      port: 0,
      fetch(req) {
        sent.push(`${req.method} ${new URL(req.url).pathname}`, req.headers.get("cache-control"));
        return new Response(null);
      },
    });
    try {
      const s3 = new R2Storage({
        endpoint: `http://127.0.0.1:${server.port}`,
        region: "us-east-1",
        accessKeyId: "AKIATEST",
        secretAccessKey: "secret",
        bucket: "assets",
      });
      await s3.putObject("cms/a.png", new Uint8Array([1]), "image/png", "public, max-age=60");
      await s3.putObject("banner.png", new Uint8Array([1]), "image/png");
      expect(sent).toEqual(["PUT /assets/cms/a.png", "public, max-age=60", "PUT /assets/banner.png", null]);
    } finally {
      server.stop(true);
    }
  });
});

describe("R2Storage.listFolders (S3 endpoint)", () => {
  it("returns the common prefixes across pages", async () => {
    const seen: URLSearchParams[] = [];
    const server = Bun.serve({
      port: 0,
      fetch(req) {
        const params = new URL(req.url).searchParams;
        seen.push(params);
        const second = params.get("continuation-token") === "next";
        const body = `<?xml version="1.0" encoding="UTF-8"?>
<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
  <Name>obs</Name><Prefix>obs-configs/</Prefix><Delimiter>/</Delimiter>
  <IsTruncated>${second ? "false" : "true"}</IsTruncated>
  ${second ? "" : "<NextContinuationToken>next</NextContinuationToken>"}
  <CommonPrefixes><Prefix>obs-configs/${second ? "b" : "a"}/</Prefix></CommonPrefixes>
</ListBucketResult>`;
        return new Response(body, { headers: { "Content-Type": "application/xml" } });
      },
    });
    try {
      const s3 = new R2Storage({
        endpoint: `http://127.0.0.1:${server.port}`,
        region: "us-east-1",
        accessKeyId: "AKIATEST",
        secretAccessKey: "secret",
        bucket: "obs",
      });
      expect(await s3.listFolders("obs-configs/")).toEqual(["obs-configs/a/", "obs-configs/b/"]);
      expect(seen[0]!.get("delimiter")).toBe("/");
      expect(seen[0]!.get("prefix")).toBe("obs-configs/");
    } finally {
      server.stop(true);
    }
  });
});
