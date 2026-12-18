import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, mock, setSystemTime, spyOn } from "bun:test";
import { Hono } from "hono";

// POST /api/live/diagnostics (SWIRL-497) against an in-memory bucket and
// table, with the Live access check and the user's secrets stubbed.

const USER_ID = "0e0e0000-0000-4000-8000-000000000497";
const STREAM_KEY = "live_own_stream_key_0123456789";
const SESSION_SECRET = "own-session-secret-abcdefghijklmnop";

/** path -> gzip bytes */
let objects: Map<string, number>;
let rows: Record<string, unknown>[];
let insertErrors: ({ code: string } | null)[];
let uploadFailsAt: string | null;
let hasAccess: boolean;
let accessChecks: number;
let reported: string[];
/** What getLiveDiagnosticsSecretRows answers; an Error is thrown. */
let secretRows: { plain: string[]; encrypted: { table: string; ciphertext: string; iv: string; tag: string }[] } | Error;
/** The stubs below answer only while this file's tests run: bun shares module mocks across files. */
let active = false;

mock.module("@/env", () => ({ env: {} }));
mock.module("@repo/sentry", () => ({
  reportError: (_error: unknown, context: string) => {
    reported.push(context);
  },
}));
mock.module("@repo/supabase", () => ({
  supabase: {
    storage: {
      from: () => ({
        upload: async (path: string, body: Blob) => {
          if (path.endsWith(`/${uploadFailsAt}`)) return { data: null, error: { message: "storage down" } };
          objects.set(path, body.size);
          return { data: { path }, error: null };
        },
        remove: async (paths: string[]) => {
          for (const path of paths) objects.delete(path);
          return { data: [], error: null };
        },
      }),
    },
  },
}));
const realQueries = await import("@repo/supabase/queries/live/diagnostics");
mock.module("@repo/supabase/queries/live/diagnostics", () => ({
  ...realQueries,
  insertLiveDiagnostics: async (_c: unknown, row: Record<string, unknown>) => {
    const error = insertErrors.shift() ?? null;
    if (!error) rows.push(row);
    return { data: null, error };
  },
  getLiveDiagnosticsSecretRows: async (_c: unknown, userId: string) => {
    expect(userId).toBe(USER_ID);
    if (secretRows instanceof Error) throw secretRows;
    return secretRows;
  },
}));
const decryptFails = (ciphertext: string): never => {
  throw new Error(`bad tag for ${ciphertext}`);
};
const realCrypto = await import("@repo/supabase/crypto");
// Taken now: once mocked, the namespace's own export is the stub.
const realDecrypt = realCrypto.decryptToken;
mock.module("@repo/supabase/crypto", () => ({
  ...realCrypto,
  decryptToken: (ciphertext: string, iv: string, tag: string) =>
    active ? (ciphertext === "ct" ? SESSION_SECRET : decryptFails(ciphertext)) : realDecrypt(ciphertext, iv, tag),
}));
const realAccess = await import("@/modules/live-sessions/access");
const realHasAccess = realAccess.accountHasLiveAccess;
mock.module("@/modules/live-sessions/access", () => ({
  ...realAccess,
  accountHasLiveAccess: async (userId: string) => {
    if (!active) return realHasAccess(userId);
    accessChecks++;
    return hasAccess;
  },
}));

let app: Hono;
let resetLimits: () => void;

beforeAll(async () => {
  active = true;
  const { liveDiagnosticsRoutes } = await import("./routes");
  ({ resetLiveDiagnosticsLimits: resetLimits } = await import("./submit"));
  app = new Hono();
  // Stands in for supabaseMiddleware(): "Bearer ok" signs in as USER_ID.
  app.use("/api/live/*", async (c, next) => {
    const signedIn = c.req.header("Authorization") === "Bearer ok";
    c.set("supabase", {
      auth: {
        getUser: async () =>
          signedIn ? { data: { user: { id: USER_ID } }, error: null } : { data: { user: null }, error: { status: 401, code: "bad_jwt" } },
      },
    } as never);
    await next();
  });
  app.route("/api/live/diagnostics", liveDiagnosticsRoutes);
});

beforeEach(() => {
  objects = new Map();
  rows = [];
  insertErrors = [];
  uploadFailsAt = null;
  hasAccess = true;
  accessChecks = 0;
  reported = [];
  secretRows = { plain: [STREAM_KEY, "short"], encrypted: [{ table: "live_sessions", ciphertext: "ct", iv: "iv", tag: "tag" }] };
  resetLimits();
});

afterEach(() => setSystemTime());
afterAll(() => {
  active = false;
});

type FileSpec = { name: string; kind: string; text?: string; gz?: Uint8Array; from_ms?: number; to_ms?: number };

const gz = (text: string) => Bun.gzipSync(new TextEncoder().encode(text));

function meta(files: FileSpec[], extra: Record<string, unknown> = {}) {
  return {
    app_version: "1.4.0 (140) release",
    device: "samsung SM-S928B",
    android: "15 (SDK 35)",
    note: "Stream died at the bridge",
    includes_location: false,
    files: files.map(({ name, kind, from_ms, to_ms }) => ({ name, kind, from_ms, to_ms })),
    ...extra,
  };
}

function form(files: FileSpec[], metaValue: unknown = meta(files)) {
  const body = new FormData();
  body.append("meta", new Blob([JSON.stringify(metaValue)], { type: "application/json" }));
  for (const f of files) body.append(f.name, new File([(f.gz ?? gz(f.text ?? "all fine")) as BlobPart], f.name, { type: "application/gzip" }));
  return body;
}

const post = (body: BodyInit, auth = "Bearer ok", headers: Record<string, string> = {}) =>
  app.request("/api/live/diagnostics", { method: "POST", body, headers: { Authorization: auth, ...headers }, duplex: "half" } as RequestInit);

/** A body that records whether anyone asked it for bytes (highWaterMark 0: nothing is pulled up front). */
function watchedStream() {
  let pulled = false;
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        pulled = true;
        controller.enqueue(new Uint8Array(1024));
        controller.close();
      },
    },
    { highWaterMark: 0 },
  );
  return { stream, pulled: () => pulled };
}

const EVENT_LOG: FileSpec = { name: "event-log.txt.gz", kind: "event-log", text: "12:00 link up\n12:01 link down\n", from_ms: 1766000000000, to_ms: 1766007200000 };
const INFO: FileSpec = { name: "info.txt.gz", kind: "info", text: "model: SM-S928B\n" };

describe("POST /api/live/diagnostics", () => {
  it("stores the files and the row and answers the ref", async () => {
    const res = await post(form([EVENT_LOG, INFO]));
    expect(res.status).toBe(201);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const { ref } = (await res.json()) as { ref: string };
    expect(ref).toMatch(/^SWD-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);

    const eventSize = gz(EVENT_LOG.text!).byteLength;
    const infoSize = gz(INFO.text!).byteLength;
    expect(Object.fromEntries(objects)).toEqual({
      [`${USER_ID}/${ref}/event-log.txt.gz`]: eventSize,
      [`${USER_ID}/${ref}/info.txt.gz`]: infoSize,
    });
    expect(rows).toEqual([
      {
        ref,
        user_id: USER_ID,
        app_version: "1.4.0 (140) release",
        device: "samsung SM-S928B",
        android: "15 (SDK 35)",
        note: "Stream died at the bridge",
        includes_location: false,
        files: [
          { name: "event-log.txt.gz", kind: "event-log", size_bytes: eventSize, from_ms: 1766000000000, to_ms: 1766007200000 },
          { name: "info.txt.gz", kind: "info", size_bytes: infoSize, from_ms: null, to_ms: null },
        ],
        size_bytes: eventSize + infoSize,
      },
    ]);
    expect(reported).toEqual([]);
  });

  it("stores a blank note as null and takes a location file with includes_location", async () => {
    const files = [{ name: "location.jsonl.gz", kind: "location", text: '{"lat":"<redacted>"}\n' }];
    const res = await post(form(files, meta(files, { includes_location: true, note: "  " })));
    expect(res.status).toBe(201);
    expect(rows[0]).toMatchObject({ includes_location: true, note: null });
  });

  it("is 401 without a token, no-store", async () => {
    const res = await post(form([INFO]), "Bearer nope");
    expect(res.status).toBe(401);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(accessChecks).toBe(0);
  });

  it("is 403 without Live access, nothing stored", async () => {
    hasAccess = false;
    expect((await post(form([INFO]))).status).toBe(403);
    expect(objects.size).toBe(0);
  });

  it("is 413 for a Content-Length over 25 MiB, before the body is read or the attempt counted", async () => {
    const body = watchedStream();
    const res = await post(body.stream, "Bearer ok", {
      "Content-Type": "multipart/form-data; boundary=x",
      "Content-Length": String(25 * 1024 * 1024 + 1),
    });
    expect(res.status).toBe(413);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(body.pulled()).toBe(false);
    expect(accessChecks).toBe(0);
    for (let i = 0; i < 3; i++) expect((await post(form([INFO]))).status).toBe(201);
  });

  it("is 413 for a chunked body that passes 25 MiB", async () => {
    const chunk = new Uint8Array(1024 * 1024);
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent++ > 26) controller.close();
        else controller.enqueue(chunk);
      },
    });
    const res = await post(stream, "Bearer ok", { "Content-Type": "multipart/form-data; boundary=x" });
    expect(res.status).toBe(413);
    expect(sent).toBeLessThan(28);
  });

  it("answers a rate-limited chunked upload with 429 without reading the body", async () => {
    // Control: an admitted request does read the same kind of body (and counts).
    const read = watchedStream();
    expect((await post(read.stream, "Bearer ok", { "Content-Type": "multipart/form-data; boundary=x" })).status).toBe(400);
    expect(read.pulled()).toBe(true);
    for (let i = 0; i < 2; i++) expect((await post(form([INFO]))).status).toBe(201);
    const body = watchedStream();
    const res = await post(body.stream, "Bearer ok", { "Content-Type": "multipart/form-data; boundary=x" });
    expect(res.status).toBe(429);
    expect(body.pulled()).toBe(false);
  });

  it("answers without Live access with 403 without reading the body", async () => {
    hasAccess = false;
    const body = watchedStream();
    expect((await post(body.stream, "Bearer ok", { "Content-Type": "multipart/form-data; boundary=x" })).status).toBe(403);
    expect(body.pulled()).toBe(false);
  });

  it("is 413 for a file that inflates past 64 MiB (gzip bomb)", async () => {
    const bomb = Bun.gzipSync(new Uint8Array(64 * 1024 * 1024 + 1));
    expect(bomb.byteLength).toBeLessThan(1024 * 1024);
    const res = await post(form([{ name: "app-log.txt.gz", kind: "app-log", gz: bomb }]));
    expect(res.status).toBe(413);
    expect(objects.size).toBe(0);
    expect(rows).toEqual([]);
  });

  it("is 413 when all files together inflate past 200 MiB", async () => {
    // 4 gzip members of 15 MiB zeros: 60 MiB inflated per file, without allocating 60 MiB here.
    const sixty = Buffer.concat(Array<Uint8Array>(4).fill(Bun.gzipSync(new Uint8Array(15 * 1024 * 1024))));
    const files = ["a", "b", "c", "d"].map((n) => ({ name: `${n}.txt.gz`, kind: "app-log", gz: sixty }));
    expect((await post(form(files))).status).toBe(413);
    expect(objects.size).toBe(0);
  });

  describe("is 400", () => {
    const cases: [string, () => FormData | string][] = [
      ["a bad file name", () => form([{ ...INFO, name: "Info.txt.gz" }])],
      ["a name without .gz", () => form([{ ...INFO, name: "info.txt" }])],
      ["an unknown kind", () => form([{ ...INFO, kind: "screenshot" }])],
      ["a location file without includes_location", () => form([{ name: "location.jsonl.gz", kind: "location" }])],
      ["duplicate names in meta", () => form([INFO, INFO])],
      [
        "a missing part",
        () => {
          const body = form([INFO]);
          body.set("meta", JSON.stringify(meta([INFO, EVENT_LOG])));
          return body;
        },
      ],
      [
        "an extra part",
        () => {
          const body = form([INFO]);
          body.append("extra.txt.gz", new File([gz("x")], "extra.txt.gz"));
          return body;
        },
      ],
      [
        "a part sent as text",
        () => {
          const body = form([]);
          body.set("meta", JSON.stringify(meta([INFO])));
          body.append(INFO.name, "not a file");
          return body;
        },
      ],
      ["more than 20 files", () => form(Array.from({ length: 21 }, (_, i) => ({ name: `f${i}.txt.gz`, kind: "app-log" })))],
      ["no meta", () => {
        const body = form([INFO]);
        body.delete("meta");
        return body;
      }],
      ["meta that is not JSON", () => {
        const body = form([INFO]);
        body.set("meta", "{nope");
        return body;
      }],
      ["a file that is not gzip", () => form([{ ...INFO, gz: new TextEncoder().encode("plain text") }])],
      ["to_ms before from_ms", () => form([{ ...INFO, from_ms: 1766007200000, to_ms: 1766000000000 }])],
      ["a body that is not multipart", () => "just text"],
    ];
    for (const [name, build] of cases) {
      it(`for ${name}`, async () => {
        const res = await post(build());
        expect(res.status).toBe(400);
        const { error } = (await res.json()) as { error: string };
        expect(error).toBeString();
        expect(objects.size).toBe(0);
        expect(rows).toEqual([]);
      });
    }
  });

  describe("is 422 with the file name, nothing stored, for", () => {
    const secrets: [string, string][] = [
      ["an srt URL", "dial srt://ingest.example:7000?streamid=abc"],
      ["an srtla URL", "SRTLA://1.2.3.4:5000"],
      ["a Bearer credential", "Authorization: Bearer abc.def-123"],
      ["a Basic credential", "basic dXNlcjpwYXNz"],
      ["a JWT", "token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl here"],
      ["the user's own stream key", `key in use ${STREAM_KEY}!`],
      ["the user's own session secret", `secret=${SESSION_SECRET}`],
    ];
    for (const [name, text] of secrets) {
      it(name, async () => {
        const res = await post(form([INFO, { name: "app-log.txt.gz", kind: "app-log", text: `line one\n${text}\n` }]));
        expect(res.status).toBe(422);
        expect(await res.json()).toEqual({ error: "This file looks like it holds a secret", file: "app-log.txt.gz" });
        expect(objects.size).toBe(0);
        expect(rows).toEqual([]);
        expect(reported).toEqual([]);
      });
    }

    it("but not for the phone's placeholders or a short own secret", async () => {
      const text = "Authorization: Bearer <redacted>\nurl <redacted>\nshort\n";
      expect((await post(form([{ name: "app-log.txt.gz", kind: "app-log", text }]))).status).toBe(201);
    });

    it("but not for a line ending in basic or bearer before the next line", async () => {
      const text = "auth mode basic\n12:00:01 link up\nsent bearer\n\t12:00:02 ok\n";
      expect((await post(form([{ name: "app-log.txt.gz", kind: "app-log", text }]))).status).toBe(201);
    });
  });

  describe("is 422 with the field name, nothing stored, for a secret in meta", () => {
    const fields: [string, Record<string, unknown>][] = [
      ["note", { note: `my key is ${STREAM_KEY}` }],
      ["note", { note: "push to srt://1.2.3.4:7000" }],
      ["device", { device: `Pixel ${SESSION_SECRET}` }],
      ["app_version", { app_version: "Bearer abcdefgh" }],
      ["android", { android: "eyJa.eyJb.sig" }],
    ];
    for (const [field, extra] of fields) {
      it(`${field}: ${Object.values(extra)[0]}`.slice(0, 60), async () => {
        const res = await post(form([INFO], meta([INFO], extra)));
        expect(res.status).toBe(422);
        expect(((await res.json()) as { file: string }).file).toBe(field);
        expect(objects.size).toBe(0);
        expect(rows).toEqual([]);
      });
    }
  });

  describe("is 500 with nothing stored when the user's secrets can't be loaded", () => {
    it("on a failed table read, reported by table only", async () => {
      secretRows = new realQueries.SecretTableError("obs_instances");
      expect((await post(form([INFO]))).status).toBe(500);
      expect(objects.size).toBe(0);
      expect(rows).toEqual([]);
      expect(reported).toEqual(["live-diagnostics: secrets (obs_instances)"]);
    });

    it("on a failed decrypt, reported by table only", async () => {
      secretRows = { plain: [], encrypted: [{ table: "plugin_sessions", ciphertext: "broken", iv: "iv", tag: "tag" }] };
      const logged: unknown[] = [];
      const spy = spyOn(console, "error").mockImplementation((...args: unknown[]) => void logged.push(args));
      try {
        expect((await post(form([INFO]))).status).toBe(500);
      } finally {
        spy.mockRestore();
      }
      expect(objects.size).toBe(0);
      expect(rows).toEqual([]);
      expect(reported).toEqual(["live-diagnostics: secrets (plugin_sessions)"]);
      expect(JSON.stringify(logged)).not.toContain("broken");
    });
  });

  it("ignores a user_id in meta: the bundle is the signed-in user's", async () => {
    const other = "0e0e0000-0000-4000-8000-000000000999";
    expect((await post(form([INFO], { ...meta([INFO]), user_id: other }))).status).toBe(201);
    expect(rows[0]).toMatchObject({ user_id: USER_ID });
    expect([...objects.keys()].every((path) => path.startsWith(`${USER_ID}/`))).toBe(true);
  });

  it("stores exactly 3 of 5 parallel uploads", async () => {
    const statuses = await Promise.all(Array.from({ length: 5 }, async () => (await post(form([INFO]))).status));
    expect(statuses.sort()).toEqual([201, 201, 201, 429, 429]);
    expect(rows).toHaveLength(3);
    expect(objects.size).toBe(3);
  });

  it("is 429 after 3 in an hour, with Retry-After", async () => {
    for (let i = 0; i < 3; i++) expect((await post(form([INFO]))).status).toBe(201);
    const res = await post(form([INFO]));
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });

  it("is 429 after 10 in a day", async () => {
    const start = Date.parse("2026-12-18T00:00:00Z");
    for (let i = 0; i < 10; i++) {
      setSystemTime(new Date(start + Math.floor(i / 3) * 61 * 60 * 1000));
      expect((await post(form([INFO]))).status).toBe(201);
    }
    setSystemTime(new Date(start + 5 * 61 * 60 * 1000));
    expect((await post(form([INFO]))).status).toBe(429);
  });

  it("removes the uploaded files when the insert fails", async () => {
    insertErrors = [{ code: "XX000" }];
    const res = await post(form([EVENT_LOG, INFO]));
    expect(res.status).toBe(500);
    expect(objects.size).toBe(0);
    expect(rows).toEqual([]);
    expect(reported).toEqual(["live-diagnostics: store"]);
  });

  it("removes the uploaded files when a later upload fails", async () => {
    uploadFailsAt = INFO.name;
    expect((await post(form([EVENT_LOG, INFO]))).status).toBe(500);
    expect(objects.size).toBe(0);
  });

  it("takes a new ref when the ref is taken", async () => {
    insertErrors = [{ code: "23505" }];
    const res = await post(form([INFO]));
    expect(res.status).toBe(201);
    const { ref } = (await res.json()) as { ref: string };
    expect([...objects.keys()]).toEqual([`${USER_ID}/${ref}/info.txt.gz`]);
    expect(rows).toHaveLength(1);
  });
});
