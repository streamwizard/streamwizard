import { afterEach, beforeEach, describe, expect, it, setSystemTime, spyOn } from "bun:test";
import * as metrics from "@repo/metrics";
import { DIAGNOSTICS_REF } from "@repo/schemas/live-diagnostics";
import * as sentry from "@repo/sentry";
import { hashStreamKey } from "@repo/supabase/queries/ingest/ingest";
import type { LiveDiagnosticsInsert } from "@repo/supabase/queries/live/diagnostics";
import { LiveDiagnosticsSecretsError, type LiveDiagnosticsSecrets } from "@repo/supabase/queries/live/diagnostics-secrets";
import { Hono } from "hono";
import { createLiveDiagnosticsRoutes } from "./routes";
import { createDiagnosticsIntake } from "./submit";

// POST /api/live/diagnostics with a bucket and a table in memory.

const USER_ID = "0e0e0000-0000-4000-8000-000000000497";
const STREAM_KEY = "0123456789abcdef".repeat(4);
const SESSION_SECRET = "own-session-secret-abcdefghijklmnop";

/** path -> gzip bytes */
let objects: Map<string, number>;
let rows: LiveDiagnosticsInsert[];
/** What the next inserts do; "stored" without one. */
let inserts: ("ref_taken" | Error)[];
let uploadFailsAt: string | null;
let removeFails: boolean;
let hasAccess: boolean | Error;
let accessChecks: number;
/** The time Bun.serve was asked to give a request, in seconds. */
let timeouts: number[];
let secrets: LiveDiagnosticsSecrets | Error;
let app: Hono;

const reported = spyOn(sentry, "reportError").mockImplementation(() => {});
const failures = spyOn(metrics, "trackLiveApiError").mockImplementation(() => {});
const contexts = () => reported.mock.calls.map(([, context]) => context);

beforeEach(() => {
  objects = new Map();
  rows = [];
  inserts = [];
  uploadFailsAt = null;
  removeFails = false;
  hasAccess = true;
  accessChecks = 0;
  timeouts = [];
  secrets = {
    streamKeys: [{ stream_key_hash: hashStreamKey(STREAM_KEY), stream_key_prefix: STREAM_KEY.slice(0, 8) }],
    secrets: [SESSION_SECRET, "short"],
    srtPassphrases: ["a-made-up-passphrase-1"],
  };
  reported.mockClear();
  failures.mockClear();

  const intake = createDiagnosticsIntake({
    hasLiveAccess: async () => {
      accessChecks++;
      if (hasAccess instanceof Error) throw hasAccess;
      return hasAccess;
    },
    getSecrets: async (userId) => {
      expect(userId).toBe(USER_ID);
      if (secrets instanceof Error) throw secrets;
      return secrets;
    },
    upload: async (path, body) => {
      if (path.endsWith(`/${uploadFailsAt}`)) throw new Error("storage down");
      objects.set(path, body.size);
    },
    remove: async (paths) => {
      if (removeFails) throw new Error("storage down");
      for (const path of paths) objects.delete(path);
    },
    insert: async (row) => {
      const next = inserts.shift();
      if (next instanceof Error) throw next;
      if (next) return next;
      rows.push(row);
      return "stored";
    },
  });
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
  app.route("/api/live/diagnostics", createLiveDiagnosticsRoutes(intake));
});

afterEach(() => setSystemTime());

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
  app.request("/api/live/diagnostics", { method: "POST", body, headers: { Authorization: auth, ...headers }, duplex: "half" } as RequestInit, {
    timeout: (_request: Request, seconds: number) => void timeouts.push(seconds),
  });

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
    expect(ref).toMatch(DIAGNOSTICS_REF);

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
    expect(contexts()).toEqual([]);
    expect(failures).not.toHaveBeenCalled();
    expect(timeouts).toEqual([120]);
  });

  it("stores a blank note as null and takes a location file with includes_location", async () => {
    const files = [{ name: "location.jsonl.gz", kind: "location", text: '{"lat":"<redacted>"}\n' }];
    const res = await post(form(files, meta(files, { includes_location: true, note: "  " })));
    expect(res.status).toBe(201);
    expect(rows[0]).toMatchObject({ includes_location: true, note: null });
  });

  // The phone's app log after a flight west: its start is read in the new zone.
  it("leaves out a start time that is after the end time", async () => {
    const files = [{ name: "applog-20261218-200000.txt.gz", kind: "app-log", from_ms: 1766007200000, to_ms: 1766006300000 }];
    expect((await post(form(files))).status).toBe(201);
    expect(rows[0]!.files).toMatchObject([{ from_ms: null, to_ms: 1766006300000 }]);
  });

  it("is 401 without a token, no-store", async () => {
    const res = await post(form([INFO]), "Bearer nope");
    expect(res.status).toBe(401);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(accessChecks).toBe(0);
    expect(failures).not.toHaveBeenCalled();
  });

  it("is 403 without Live access, nothing stored", async () => {
    hasAccess = false;
    expect((await post(form([INFO]))).status).toBe(403);
    expect(objects.size).toBe(0);
    expect(failures.mock.calls).toEqual([[{ userId: USER_ID, action: "diagnostics", reason: "no_access", status: 403 }]]);
  });

  it("is 500, never 403, when Live access can't be read", async () => {
    hasAccess = new Error("database down");
    expect((await post(form([INFO]))).status).toBe(500);
    expect(contexts()).toEqual(["live-diagnostics.access"]);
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
    expect(failures.mock.calls).toEqual([[{ userId: USER_ID, action: "diagnostics", reason: "too_large", status: 413 }]]);
    for (let i = 0; i < 3; i++) expect((await post(form([INFO]))).status).toBe(201);
  });

  it("is 400 for a body that isn't multipart/form-data, before it is read or the attempt counted", async () => {
    for (const type of ["application/x-www-form-urlencoded", "multipart/form-data-x", "text/plain; multipart/form-data"]) {
      const body = watchedStream();
      const res = await post(body.stream, "Bearer ok", { "Content-Type": type });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "Expected multipart/form-data" });
      expect(body.pulled()).toBe(false);
    }
    expect(accessChecks).toBe(0);
    expect(failures.mock.calls[0]).toEqual([{ userId: USER_ID, action: "diagnostics", reason: "bad_request", status: 400 }]);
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
    expect(failures.mock.calls).toEqual([[{ userId: USER_ID, action: "diagnostics", reason: "too_large", status: 413 }]]);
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

  it("is 413 for a file that inflates past 64 MiB", async () => {
    const file = Bun.gzipSync(new Uint8Array(64 * 1024 * 1024 + 1));
    expect(file.byteLength).toBeLessThan(1024 * 1024);
    const res = await post(form([{ name: "app-log.txt.gz", kind: "app-log", gz: file }]));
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
      ["a meta part over 64 KiB", () => {
        const body = form([INFO]);
        body.set("meta", JSON.stringify({ ...meta([INFO]), extra: "x".repeat(64 * 1024) }));
        return body;
      }],
      ["meta that is not JSON", () => {
        const body = form([INFO]);
        body.set("meta", "{nope");
        return body;
      }],
      ["a file that is not gzip", () => form([{ ...INFO, gz: new TextEncoder().encode("plain text") }])],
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
      ["the user's own SRT passphrase", "listening with a-made-up-passphrase-1"],
    ];
    for (const [name, text] of secrets) {
      it(name, async () => {
        const res = await post(form([INFO, { name: "app-log.txt.gz", kind: "app-log", text: `line one\n${text}\n` }]));
        expect(res.status).toBe(422);
        expect(await res.json()).toEqual({ error: "This file looks like it holds a secret", file: "app-log.txt.gz" });
        expect(objects.size).toBe(0);
        expect(rows).toEqual([]);
        expect(contexts()).toEqual([]);
        expect(failures.mock.calls).toEqual([[{ userId: USER_ID, action: "diagnostics", reason: "secret", status: 422 }]]);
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

  it("never repeats in a 400 what a part held or was called", async () => {
    const body = form([INFO]);
    body.append("my-private-part", new File([gz("x")], "x"));
    expect(await (await post(body)).text()).not.toContain("my-private-part");
    const bad = form([INFO], { ...meta([INFO]), includes_location: "my-private-answer" });
    expect(await (await post(bad)).text()).not.toContain("my-private-answer");
  });

  it("is 500 with nothing stored when the user's secrets can't be read", async () => {
    secrets = new LiveDiagnosticsSecretsError("obs_instances");
    expect((await post(form([INFO]))).status).toBe(500);
    expect(objects.size).toBe(0);
    expect(rows).toEqual([]);
    expect(reported.mock.calls).toEqual([[secrets, "live-diagnostics.submit", { userId: USER_ID }]]);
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
    inserts = [new Error("XX000")];
    const res = await post(form([EVENT_LOG, INFO]));
    expect(res.status).toBe(500);
    expect(objects.size).toBe(0);
    expect(rows).toEqual([]);
    expect(contexts()).toEqual(["live-diagnostics.submit"]);
  });

  it("removes the uploaded files when a later upload fails", async () => {
    uploadFailsAt = INFO.name;
    expect((await post(form([EVENT_LOG, INFO]))).status).toBe(500);
    expect(objects.size).toBe(0);
  });

  it("takes a new ref when the ref is taken", async () => {
    inserts = ["ref_taken"];
    const res = await post(form([INFO]));
    expect(res.status).toBe(201);
    const { ref } = (await res.json()) as { ref: string };
    expect([...objects.keys()]).toEqual([`${USER_ID}/${ref}/info.txt.gz`]);
    expect(rows).toHaveLength(1);
  });

  it("gives up after 3 taken refs, with nothing left behind", async () => {
    inserts = ["ref_taken", "ref_taken", "ref_taken"];
    expect((await post(form([INFO]))).status).toBe(500);
    expect(objects.size).toBe(0);
    expect(contexts()).toEqual(["live-diagnostics.submit"]);
  });

  it("reports files it can't remove again, and still answers 500", async () => {
    inserts = [new Error("XX000")];
    removeFails = true;
    expect((await post(form([INFO]))).status).toBe(500);
    expect(contexts()).toEqual(["live-diagnostics.clean-up", "live-diagnostics.submit"]);
  });
});
