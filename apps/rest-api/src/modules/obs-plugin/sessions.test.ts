import { afterEach, beforeEach, describe, expect, it, setSystemTime, spyOn } from "bun:test";
import { decryptToken } from "@repo/supabase/crypto";
import {
  answer,
  call,
  create,
  type CreatedSession,
  db,
  failPayment,
  end,
  env,
  feeds,
  INSTANCE_A,
  INSTANCE_A2,
  INSTANCE_B,
  INVALID_TOKEN,
  LOST_ACCESS,
  NO_ACCESS,
  NOT_FOUND,
  open,
  PLUGIN_ENDPOINTS,
  renew,
  reports,
  resetPluginApi,
  revokeInstance,
  sha256,
  tokenOf,
  unknownToken,
  USER_A,
} from "./plugin-api.fixture";

beforeEach(resetPluginApi);
afterEach(() => void setSystemTime());

const session = (id: string) => db.sessions.get(id)!;

describe("POST /api/obs-plugin/sessions", () => {
  it("opens a session: what crates/plugin-auth reads, and the secret stored encrypted", async () => {
    setSystemTime(new Date("2026-11-26T11:00:00.000Z"));
    const res = await create(INSTANCE_A, { ip: "203.0.113.7" });
    expect(res.status).toBe(201);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as CreatedSession;
    expect(body).toEqual({
      session_id: expect.stringMatching(/^[0-9a-f]{16}$/),
      session_secret: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      protocol_version: 1,
      ingest: PLUGIN_ENDPOINTS,
      expires_at: "2026-11-27T11:00:00.000Z",
      expires_in: 86400,
      latency_ms: 300,
      instance: { id: INSTANCE_A, name: "Studio PC" },
      account: { display_name: "streamer_a" },
    });

    const row = session(body.session_id);
    expect(row).toMatchObject({
      instance_id: INSTANCE_A,
      user_id: USER_A,
      protocol_version: 1,
      created_ip: "203.0.113.7",
    });
    expect(JSON.stringify(row)).not.toContain(body.session_secret);
    expect(decryptToken(row.secret_ciphertext, row.secret_iv, row.secret_tag)).toBe(body.session_secret);
  });

  it("gives a new session every time, and ends the instance's previous one but not another instance's", async () => {
    const other = await open(INSTANCE_A2);
    const mine = [await open(), await open(), await open()];
    const all = [other, ...mine];
    expect(new Set(all.map((s) => s.session_id)).size).toBe(4);
    expect(new Set(all.map((s) => s.session_secret)).size).toBe(4);
    expect(mine.map((s) => session(s.session_id).revoked_at !== null)).toEqual([true, true, false]);
    expect(session(other.session_id).revoked_at).toBeNull();
  });

  it("uses the plugin's lifetime and latency settings", async () => {
    setSystemTime(new Date("2026-11-26T11:00:00.000Z"));
    Object.assign(env, { LIVE_PLUGIN_SESSION_LIFETIME_S: 600, LIVE_PLUGIN_LATENCY_MS: 450 });
    expect(await open()).toMatchObject({ expires_at: "2026-11-26T11:10:00.000Z", expires_in: 600, latency_ms: 450 });
  });

  it("an account without a name gets an empty one", async () => {
    db.names.set(USER_A, null);
    expect((await open()).account).toEqual({ display_name: "" });
  });

  it("an address that isn't an IP is stored as null", async () => {
    const { session_id } = (await (await create(INSTANCE_A, { ip: "unknown" })).json()) as CreatedSession;
    expect(session(session_id).created_ip).toBeNull();
  });

  it("401 when the token is revoked or replaced between the check and the insert", async () => {
    db.beforeInsert = () => revokeInstance(INSTANCE_A);
    expect(await answer(create())).toEqual(INVALID_TOKEN);
    db.beforeInsert = () => void (db.instances.get(INSTANCE_B)!.token_hash = sha256("another token"));
    expect(await answer(create(INSTANCE_B))).toEqual(INVALID_TOKEN);
    expect(db.sessions.size).toBe(0);
  });

  it.each(LOST_ACCESS)("403 for an account when %s", async (_why, loseAccess) => {
    loseAccess();
    expect(await answer(create())).toEqual(NO_ACCESS);
    expect(db.inserts).toBe(0);
  });

  it("after a failed payment only while a stream is running", async () => {
    failPayment(USER_A);
    expect(await answer(create())).toEqual(NO_ACCESS);
    db.streaming.add(USER_A);
    await open();
  });

  it("the token still works once the account has a plan again", async () => {
    db.planHolders.delete(USER_A);
    expect(await answer(create())).toEqual(NO_ACCESS);
    db.planHolders.add(USER_A);
    await open();
  });

  it("503 when there is nowhere to connect to; a dead token still hears that first", async () => {
    env.LIVE_PLUGIN_INGEST_ENDPOINTS = [];
    expect(await answer(create())).toEqual({
      status: 503,
      body: { error: "Live streaming is not available right now" },
    });
    expect(db.inserts).toBe(0);
    expect(await answer(create(INSTANCE_A, { auth: unknownToken() }))).toEqual(INVALID_TOKEN);
  });

  it("tries another wire id when one is taken, three times in all", async () => {
    db.takenWireIds = 2;
    await open();
    expect(db.inserts).toBe(3);
    db.takenWireIds = 3;
    expect((await create()).status).toBe(500);
    expect(db.inserts).toBe(6);
  });

  const ofInstance = ["plugin-sessions.create", { instanceId: INSTANCE_A }];
  it.each([
    ["token", ["plugin-sessions.check-token", undefined]],
    ["plan", ofInstance],
    ["ban", ofInstance],
    ["profile", ofInstance],
    ["nodes", ["live-sessions.load-nodes", undefined]],
    ["phone", ofInstance],
    ["name", ofInstance],
    ["create", ofInstance],
  ] as const)(
    "500 when the %s can't be read or written, never a 401 or 403; the token still works after",
    async (what, report) => {
      db.failing.add(what);
      expect(await answer(create())).toEqual({ status: 500, body: { error: "Could not start the session" } });
      expect(reports.map((r) => [r.context, r.extra])).toEqual([[...report]]);
      db.failing.clear();
      await open();
    },
  );
});

describe("the plugin's version", () => {
  const as = (userAgent: string) => create(INSTANCE_A, { userAgent });

  it("426 for one below LIVE_PLUGIN_MIN_VERSION, on opening only", async () => {
    const { session_id } = await open();
    env.LIVE_PLUGIN_MIN_VERSION = "0.2.0";
    const res = await as("streamwizard-obs-plugin/0.1.0");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await answer(Promise.resolve(res))).toEqual({
      status: 426,
      body: { error: "Update required", message: expect.stringContaining("Update it"), min_version: "0.2.0" },
    });
    expect(db.sessions.size).toBe(1);
    expect((await renew(session_id)).status).toBe(200);
    expect((await end(session_id)).status).toBe(204);
    expect((await as("streamwizard-obs-plugin/0.2.0")).status).toBe(201);
  });

  it("is stored as x.y.z, or null without a readable one", async () => {
    for (const [userAgent, build] of [
      ["streamwizard-obs-plugin/0.3.1-rc2 libcurl/8.5", "0.3.1"],
      ["", null],
      ["curl/8.0", null],
      ["streamwizard-obs-plugin/1.2", null],
      ["streamwizard-obs-plugin/70000.0.0", null],
      ["streamwizard-live-android/1.2.3", null],
    ] as const) {
      const { session_id } = (await (await as(userAgent)).json()) as CreatedSession;
      expect(session(session_id).client_build).toBe(build);
    }
  });
});

describe("POST /api/obs-plugin/sessions/:session_id/renew", () => {
  it("the session lasts its lifetime from now, and the answer has no secret", async () => {
    setSystemTime(new Date("2026-11-26T11:00:00.000Z"));
    const { session_id } = await open();
    setSystemTime(new Date("2026-11-27T10:00:00.000Z"));
    const res = await renew(session_id);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ session_id, expires_at: "2026-11-28T10:00:00.000Z", expires_in: 86400 });
  });

  it("one 404 for an unknown or malformed id, another instance's session, and one that is over", async () => {
    setSystemTime(new Date("2026-11-26T11:00:00.000Z"));
    expect(await answer(renew("9f3c2a71e04b5d18"))).toEqual(NOT_FOUND);
    expect(await answer(renew("NOT-A-WIRE-ID"))).toEqual(NOT_FOUND);

    const ended = await open();
    expect(await answer(renew(ended.session_id, INSTANCE_A2))).toEqual(NOT_FOUND);
    expect(await answer(renew(ended.session_id, INSTANCE_B))).toEqual(NOT_FOUND);
    await end(ended.session_id);
    expect(await answer(renew(ended.session_id))).toEqual(NOT_FOUND);

    const replaced = await open(INSTANCE_A2);
    await open(INSTANCE_A2);
    expect(await answer(renew(replaced.session_id, INSTANCE_A2))).toEqual(NOT_FOUND);

    const expired = await open(INSTANCE_B);
    setSystemTime(new Date("2026-11-27T11:00:00.000Z"));
    expect(await answer(renew(expired.session_id, INSTANCE_B))).toEqual(NOT_FOUND);
  });

  it("goes on after a failed payment", async () => {
    const { session_id } = await open();
    failPayment(USER_A);
    expect((await renew(session_id)).status).toBe(200);
  });

  it.each(LOST_ACCESS)("404 for an account when %s: the session runs out", async (_why, loseAccess) => {
    const { session_id } = await open();
    const { expires_at } = session(session_id);
    loseAccess();
    expect(await answer(renew(session_id))).toEqual(NOT_FOUND);
    expect(session(session_id).expires_at).toBe(expires_at);
  });

  it("a read or write that fails is a 500, never a 404, so the plugin tries again", async () => {
    const { session_id } = await open();
    for (const what of ["token", "plan", "ban", "profile", "renew"] as const) {
      db.failing.add(what);
      expect(await answer(renew(session_id))).toEqual({ status: 500, body: { error: "Could not renew the session" } });
      db.failing.clear();
    }
    expect(reports.map((r) => [r.context, r.extra])).toEqual([
      ["plugin-sessions.check-token", undefined],
      ...Array(4).fill(["plugin-sessions.renew", { instanceId: INSTANCE_A }]),
    ]);
    expect((await renew(session_id)).status).toBe(200);
  });
});

describe("POST /api/obs-plugin/sessions/:session_id/end", () => {
  it("ends the session, and again is fine, also for one that was replaced", async () => {
    const replaced = await open();
    const { session_id } = await open();
    const res = await end(session_id);
    expect(res.status).toBe(204);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.text()).toBe("");
    expect(session(session_id).ended_at).not.toBeNull();
    expect((await end(session_id)).status).toBe(204);
    expect((await end(replaced.session_id)).status).toBe(204);
  });

  it("the same 404 for another instance's session as for an unknown or malformed id", async () => {
    const { session_id } = await open();
    for (const res of [
      end(session_id, INSTANCE_A2),
      end(session_id, INSTANCE_B),
      end("9f3c2a71e04b5d18"),
      end("nope"),
    ]) {
      expect(await answer(res)).toEqual(NOT_FOUND);
    }
    expect(session(session_id).ended_at).toBeNull();
  });

  it.each(LOST_ACCESS)("still ends it for an account when %s", async (_why, loseAccess) => {
    const { session_id } = await open();
    loseAccess();
    expect((await end(session_id)).status).toBe(204);
    expect(session(session_id).ended_at).not.toBeNull();
  });

  it("a write that fails is a 500, never a 404: the plugin would take that for ended", async () => {
    const { session_id } = await open();
    db.failing.add("end");
    expect(await answer(end(session_id))).toEqual({ status: 500, body: { error: "Could not end the session" } });
    expect(reports.map((r) => [r.context, r.extra])).toEqual([["plugin-sessions.end", { instanceId: INSTANCE_A }]]);
  });
});

it("reports once an hour when an instance opens more than 10 sessions in it", async () => {
  setSystemTime(new Date("2026-11-26T11:00:00.000Z"));
  for (let i = 0; i < 6; i++) await open();
  setSystemTime(new Date("2026-11-26T11:01:01.000Z"));
  for (let i = 0; i < 4; i++) await open();
  expect(reports).toHaveLength(0);
  await open();
  await open();
  const report = {
    context: "plugin-sessions.many-sessions",
    message: "An OBS plugin opened more than 10 sessions in an hour",
    extra: { instanceId: INSTANCE_A },
  };
  expect(reports).toEqual([report]);

  for (const minute of ["01", "03"]) {
    setSystemTime(new Date(`2026-11-26T12:${minute}:00.000Z`));
    for (let i = 0; i < 6; i++) await open();
  }
  expect(reports).toEqual([report, report]);
});

it("no token, token hash or session secret in the logs, the reports or an answer other than the opening", async () => {
  const logged: unknown[] = [];
  const spies = (["log", "info", "warn", "error", "debug"] as const).map((level) =>
    spyOn(console, level).mockImplementation((...args) => void logged.push(...args)),
  );
  try {
    const mine = await open();
    const second = await open(INSTANCE_A2);
    const unknown = unknownToken();
    const texts: string[] = [];
    const keep = async (res: Promise<Response>) => void texts.push(await (await res).text());

    const failing = ["token", "tokens", "plan", "phone", "create", "renew", "end", "session", "feeds"] as const;
    for (const [minute, what] of failing.entries()) {
      setSystemTime(new Date(Date.UTC(2026, 10, 26, 11, minute)));
      db.failing.add(what);
      await keep(create(INSTANCE_B));
      await keep(renew(mine.session_id));
      await keep(end(second.session_id, INSTANCE_A2));
      await keep(feeds());
      db.failing.clear();
    }
    await keep(renew(mine.session_id));
    await keep(feeds());
    await keep(call("POST", "/sessions", { auth: unknown }));
    for (let i = 0; i < 7; i++)
      await keep(create(INSTANCE_A2, { auth: `Bearer ${tokenOf(INSTANCE_A2)}` }).then(refusal));
    revokeInstance(INSTANCE_A);
    await keep(create());
    await keep(renew(mine.session_id));

    const output = [...logged.map((entry) => Bun.inspect(entry)), JSON.stringify(reports), ...texts].join("\n");
    expect(reports.length).toBeGreaterThan(0);
    const secrets = [INSTANCE_A, INSTANCE_A2, INSTANCE_B].map(tokenOf);
    for (const secret of [...secrets, unknown.slice("Bearer ".length), mine.session_secret, second.session_secret]) {
      expect(output).not.toContain(secret);
      expect(output).not.toContain(sha256(secret));
    }
    expect(output).not.toContain("swlp_");
  } finally {
    for (const spy of spies) spy.mockRestore();
  }

  /** The opening is where a secret belongs. */
  function refusal(res: Response): Response {
    return res.status === 201 ? new Response() : res;
  }
});
