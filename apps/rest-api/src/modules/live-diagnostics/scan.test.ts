import { describe, expect, it } from "bun:test";
import { hashStreamKey } from "@repo/supabase/queries/ingest/ingest";
import { scanGzip } from "./scan";
import { createSecretCheck } from "./secret-check";

const STREAM_KEY = "0123456789abcdef".repeat(4);
const MB = 1024 * 1024;

const isSecret = () =>
  createSecretCheck({
    streamKeys: [{ stream_key_hash: hashStreamKey(STREAM_KEY), stream_key_prefix: STREAM_KEY.slice(0, 8) }],
    secrets: ["own-session-secret"],
    srtPassphrases: [],
  });
const gz = (text: string) => new Blob([Bun.gzipSync(new TextEncoder().encode(text)) as BlobPart]);
const filler = (length: number) => "a quiet log line\n".repeat(Math.ceil(length / 17)).slice(0, length);

describe("scanGzip", () => {
  it("finds a secret or a stream key cut by a block edge (1 MiB blocks)", async () => {
    for (const offset of [MB - 5, MB - 20, 2 * MB + 3]) {
      for (const secret of [STREAM_KEY, "own-session-secret"]) {
        const text = `${filler(offset)}${secret}\n${filler(1000)}`;
        expect(await scanGzip(gz(text), 64 * MB, isSecret())).toEqual({ ok: false, reason: "secret" });
      }
    }
  });

  it("finds a JWT that crosses a block edge", async () => {
    const jwt = `eyJ${"h".repeat(30)}.${"p".repeat(3000)}.${"s".repeat(40)}`;
    expect((await scanGzip(gz(`${filler(MB - 1500)} ${jwt}\n`), 64 * MB, isSecret())).ok).toBe(false);
  });

  it("passes clean text and counts its bytes; refuses past the cap and bad gzip", async () => {
    const text = filler(3 * MB);
    expect(await scanGzip(gz(text), 64 * MB, isSecret())).toEqual({ ok: true, bytes: text.length });
    expect(await scanGzip(gz(text), MB, isSecret())).toEqual({ ok: false, reason: "too_large" });
    expect(await scanGzip(new Blob(["not gzip"]), 1024, isSecret())).toEqual({ ok: false, reason: "bad_gzip" });
    const half = gz(text).slice(0, 100);
    expect(await scanGzip(half, 64 * MB, isSecret())).toEqual({ ok: false, reason: "bad_gzip" });
  });
});
