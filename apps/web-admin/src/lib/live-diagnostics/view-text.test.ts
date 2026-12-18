import { describe, expect, test } from "bun:test";
import { gunzipTail, MAX_INFLATED_BYTES, tailText, VIEW_MAX_BYTES } from "./view-text";

const MiB = 1024 * 1024;
const enc = (s: string) => new TextEncoder().encode(s);
/** Numbered lines of about 100 bytes, `bytes` in all (roughly). */
const lines = (bytes: number) => Array.from({ length: Math.ceil(bytes / 100) }, (_, i) => `line ${String(i).padStart(8, "0")} ${"é".repeat(40)} end`).join("\n");

describe("tailText", () => {
  test("text that fits is shown whole, no marker", () => {
    const text = lines(VIEW_MAX_BYTES / 2);
    expect(tailText(enc(text))).toBe(text);
  });

  test("longer text: the last 2 MiB from a line start, after the marker line", () => {
    const text = lines(3 * MiB);
    const bytes = enc(text);
    const out = tailText(bytes).split("\n");
    expect(out[0]).toBe(`# showing the last 2 MiB of ${(bytes.byteLength / MiB).toFixed(1)} MiB; download for all of it`);
    const shown = out.slice(1);
    // Every shown line is a whole line of the file, and the file's end is there.
    const all = new Set(text.split("\n"));
    for (const line of shown) expect(all.has(line)).toBe(true);
    expect(shown.at(-1)).toBe(text.split("\n").at(-1));
    expect(enc(shown.join("\n")).byteLength).toBeLessThanOrEqual(VIEW_MAX_BYTES);
    expect(enc(shown.join("\n")).byteLength).toBeGreaterThan(VIEW_MAX_BYTES - 200);
  });

  test("a last 2 MiB with no line start shows nothing of it, never half a line", () => {
    const out = tailText(enc("x".repeat(3 * MiB)));
    expect(out.split("\n")).toHaveLength(2);
    expect(out.endsWith("\n")).toBe(true);
  });
});

describe("gunzipTail", () => {
  test("keeps the end and counts the whole size", async () => {
    const text = lines(5 * MiB);
    const res = (await gunzipTail(new Blob([Bun.gzipSync(enc(text))])))!;
    expect(res.total).toBe(enc(text).byteLength);
    expect(res.tail.byteLength).toBeGreaterThanOrEqual(VIEW_MAX_BYTES);
    expect(res.tail.byteLength).toBeLessThan(VIEW_MAX_BYTES + 2 * MiB);
    expect(new TextDecoder().decode(res.tail).endsWith(text.slice(-1000))).toBe(true);
  });

  test("a gzip bomb stops at the cap", async () => {
    const bomb = Bun.gzipSync(new Uint8Array(MAX_INFLATED_BYTES * 2));
    expect(bomb.byteLength).toBeLessThan(MiB);
    expect(await gunzipTail(new Blob([bomb]))).toBeNull();
  });

  test("one byte over the cap is refused, at the cap is shown", async () => {
    const gz = (n: number) => new Blob([Bun.gzipSync(new Uint8Array(n))]);
    expect(await gunzipTail(gz(MiB + 1), 1024, MiB)).toBeNull();
    expect((await gunzipTail(gz(MiB), 1024, MiB))!.total).toBe(MiB);
  });

  test("not gzip: an error, not text", async () => {
    await expect(gunzipTail(new Blob([enc("plain text")]))).rejects.toThrow();
  });
});
