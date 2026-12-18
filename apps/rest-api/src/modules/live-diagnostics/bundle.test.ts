import { describe, expect, it } from "bun:test";
import { newDiagnosticsRef, scanGzip } from "./bundle";

describe("newDiagnosticsRef", () => {
  it("is SWD- and two groups of 4 Crockford base32 characters, spread over the alphabet", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 2000; i++) {
      const ref = newDiagnosticsRef();
      expect(ref).toMatch(/^SWD-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
      for (const ch of ref.slice(4).replace("-", "")) seen.add(ch);
    }
    // No I, L, O or U; every one of the 32 others shows up.
    expect(seen.size).toBe(32);
  });
});

describe("scanGzip", () => {
  const OWN = "own-stream-key-0123456789";
  const gz = (text: string) => new Blob([Bun.gzipSync(new TextEncoder().encode(text)) as BlobPart]);
  const filler = (n: number) => "a quiet log line\n".repeat(Math.ceil(n / 17)).slice(0, n);

  it("finds a secret cut by a block edge (1 MiB blocks)", async () => {
    for (const offset of [1024 * 1024 - 5, 1024 * 1024 - 20, 2 * 1024 * 1024 + 3]) {
      const text = `${filler(offset)}${OWN}\n${filler(1000)}`;
      expect(await scanGzip(gz(text), 64 * 1024 * 1024, [OWN])).toEqual({ ok: false, reason: "secret" });
    }
  });

  it("finds a JWT that crosses a block edge", async () => {
    const jwt = `eyJ${"h".repeat(30)}.${"p".repeat(3000)}.${"s".repeat(40)}`;
    const text = `${filler(1024 * 1024 - 1500)} ${jwt}\n`;
    expect((await scanGzip(gz(text), 64 * 1024 * 1024, [])).ok).toBe(false);
  });

  it("passes clean text and counts its bytes; refuses past the cap and bad gzip", async () => {
    const text = filler(3 * 1024 * 1024);
    expect(await scanGzip(gz(text), 64 * 1024 * 1024, [OWN])).toEqual({ ok: true, bytes: text.length });
    expect(await scanGzip(gz(text), 1024 * 1024, [OWN])).toEqual({ ok: false, reason: "too_large" });
    expect(await scanGzip(new Blob(["not gzip"]), 1024, [])).toEqual({ ok: false, reason: "bad_gzip" });
  });
});
