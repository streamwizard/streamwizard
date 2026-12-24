import { afterEach, describe, expect, test } from "bun:test";
import { LINE_CUT } from "@repo/schemas/redact";
import { buildLokiQuery, escapeLogqlRegex, LOKI_LIMIT, MAX_LOKI_BYTES, MAX_LOKI_LINE, queryLokiLines } from "./loki";

const USER = "4f1b6a52-6a43-4b8e-9d0e-000000000001";
const SESSION = "4f1b6a52-6a43-4b8e-9d0e-0000000000a1";
const RANGE = { fromMs: 1_766_000_000_000, toMs: 1_766_000_600_000, capped: false, clamped: false };
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("LogQL", () => {
  test("regex and string metacharacters are escaped", () => {
    expect(escapeLogqlRegex('a.b|c"d\\e(f)')).toBe('a\\\\.b\\\\|c\\"d\\\\\\\\e\\\\(f\\\\)');
  });

  test("only UUIDs and wire ids go in; the services are the Live ones", () => {
    const q = buildLokiQuery(USER, [SESSION, "0123456789abcdef", `x" |~ ".*`, "abc", "0123456789ABCDEF", "0123456789abcdef0"]);
    expect(q).toBe(
      `{service=~"ingest|ingest-b|switcher|obs-instance-manager|rest-api|ws-server"} |~ "${USER}|${SESSION}|0123456789abcdef"`,
    );
    expect(() => buildLokiQuery(`${USER}"`, [])).toThrow("Invalid user id");
  });
});

describe("queryLokiLines", () => {
  test("asks for the range, newest 2000, and returns redacted lines oldest first", async () => {
    let asked: URL | null = null;
    globalThis.fetch = (async (input: string) => {
      asked = new URL(input);
      return Response.json({
        status: "success",
        data: {
          resultType: "streams",
          result: [
            { stream: { service: "ingest" }, values: [["1766000002000000000", `user=${USER} from 203.0.113.9:5000 Authorization: Bearer abc.def`]] },
            { stream: { service: "switcher" }, values: [["1766000001000000000", "switched to BRB"]] },
          ],
        },
      });
    }) as unknown as typeof fetch;
    const lines = await queryLokiLines("http://loki.test/", USER, [SESSION], RANGE);
    expect(asked!.pathname).toBe("/loki/api/v1/query_range");
    expect(Object.fromEntries(asked!.searchParams)).toMatchObject({
      start: "1766000000000000000",
      end: "1766000600000000000",
      limit: String(LOKI_LIMIT),
      direction: "backward",
    });
    expect(lines).toEqual([
      { timeMs: 1_766_000_001_000, service: "switcher", line: "switched to BRB" },
      { timeMs: 1_766_000_002_000, service: "ingest", line: `user=${USER} from <ip>:5000 Authorization: <redacted>` },
    ]);
  });

  test("a failed or odd answer throws", async () => {
    globalThis.fetch = (async () => new Response("nope", { status: 502 })) as unknown as typeof fetch;
    await expect(queryLokiLines("http://loki.test", USER, [], RANGE)).rejects.toThrow("502");
    globalThis.fetch = (async () => Response.json({ data: { result: "x" } })) as unknown as typeof fetch;
    await expect(queryLokiLines("http://loki.test", USER, [], RANGE)).rejects.toThrow();
  });

  test("long lines are cut before they are redacted", async () => {
    const long = `${"word ".repeat(4000)}tail-secret`;
    globalThis.fetch = (async () => Response.json({ data: { result: [{ stream: { service: "ingest" }, values: [["1766000001000000000", long]] }] } })) as unknown as typeof fetch;
    const [line] = await queryLokiLines("http://loki.test", USER, [], RANGE);
    expect(line!.line.length).toBeLessThanOrEqual(MAX_LOKI_LINE + LINE_CUT.length);
    expect(line!.line.endsWith(LINE_CUT)).toBe(true);
    expect(line!.line).not.toContain("tail-secret");
  });

  test("an answer over the byte cap is refused without a Content-Length, and the stream is cancelled", async () => {
    let cancelled = false;
    let sent = 0;
    const chunk = new TextEncoder().encode("x".repeat(1024 * 1024));
    globalThis.fetch = (async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          pull(c) {
            sent += chunk.byteLength;
            c.enqueue(chunk);
          },
          cancel() {
            cancelled = true;
          },
        }),
      )) as unknown as typeof fetch;
    await expect(queryLokiLines("http://loki.test", USER, [], RANGE)).rejects.toThrow("over");
    expect(cancelled).toBe(true);
    expect(sent).toBeLessThanOrEqual(MAX_LOKI_BYTES + 2 * chunk.byteLength);
  });

  test("a Loki that doesn't answer is given up on after the timeout", async () => {
    globalThis.fetch = ((_url: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)))) as unknown as typeof fetch;
    const t0 = performance.now();
    await expect(queryLokiLines("http://loki.test", USER, [], RANGE, 30)).rejects.toThrow();
    expect(performance.now() - t0).toBeLessThan(1000);
  });
});
