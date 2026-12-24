import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import {
  answerOf,
  call,
  create,
  created,
  db,
  failures,
  KEY_A1,
  KEY_A2,
  renew,
  reports,
  resetLive,
  unknownKey,
  USER_A,
} from "./live.fixture";

const cloudObs = await import("@/modules/live-sessions/cloud-obs");
const cloudObsSession = await import("@/modules/live-sessions/cloud-obs-session");
const regions = await import("@/modules/live-sessions/regions");
const resetLatency = await import("@/modules/live-sessions/reset-latency");

// What /api/live answers for what the functions behind it say, what is counted
// of it, and that no secret ends up in a log. The app reads the status, and
// `code` or `error` where one status has several meanings.

beforeEach(resetLive);
afterAll(() => mock.restore());

const WAIT = { ok: false, reason: "rate_limited", retryAfterSeconds: 5 } as const;
const TOO_MANY = { error: "Too many attempts. Try again later." };

const start = spyOn(cloudObs, "startCloudObs");
const state = spyOn(cloudObs, "getCloudObsState");
const session = spyOn(cloudObsSession, "openCloudObsSession");
const list = spyOn(regions, "listLiveRegions");
const reset = spyOn(resetLatency, "resetLiveLatency");
beforeEach(() => {
  for (const spy of [start, state, session, list, reset]) spy.mockReset();
});

describe("GET /api/live/regions", () => {
  test("the list", async () => {
    const regionList = {
      regions: [{ id: "eu-west", label: "EU West", ping: { host: "eu-1.example.test", port: 7000 } }],
      default: "eu-west",
    };
    list.mockResolvedValue({ ok: true, list: regionList });
    expect(await answerOf(await call("GET", "/regions"))).toEqual([200, regionList]);
    expect(list).toHaveBeenCalledWith(USER_A);
  });

  test("the refusals", async () => {
    list.mockResolvedValueOnce({ ok: false, reason: "no_access" });
    const noAccess = { error: "This account has no access to StreamWizard Live" };
    expect(await answerOf(await call("GET", "/regions"))).toEqual([403, noAccess]);
    list.mockResolvedValueOnce({ ok: false, reason: "failed" });
    expect(await answerOf(await call("GET", "/regions"))).toEqual([500, { error: "Could not list the regions" }]);
    list.mockResolvedValueOnce(WAIT);
    expect(await answerOf(await call("GET", "/regions"))).toEqual([429, TOO_MANY]);
  });
});

describe("GET /api/live/cloud-obs", () => {
  test("the state, or why not", async () => {
    state.mockResolvedValueOnce({ ok: true, state: "starting" });
    expect(await answerOf(await call("GET", "/cloud-obs"))).toEqual([200, { state: "starting" }]);
    expect(state).toHaveBeenCalledWith(USER_A);
    state.mockResolvedValueOnce({ ok: false, reason: "failed" });
    expect(await answerOf(await call("GET", "/cloud-obs"))).toEqual([
      500,
      { error: "Could not read the Cloud OBS state" },
    ]);
    state.mockResolvedValueOnce(WAIT);
    expect(await answerOf(await call("GET", "/cloud-obs"))).toEqual([429, TOO_MANY]);
  });
});

describe("POST /api/live/cloud-obs/start", () => {
  test.each([
    [{ ok: true, state: "starting", accepted: true }, 202, { state: "starting" }],
    [{ ok: true, state: "starting", accepted: false }, 200, { state: "starting" }],
    [{ ok: true, state: "running", accepted: false }, 200, { state: "running" }],
    [WAIT, 429, TOO_MANY],
    [{ ok: false, reason: "no_instance" }, 404, { error: "No Cloud OBS on this account", code: "no_instance" }],
    [
      { ok: false, reason: "plan_required" },
      403,
      { error: "Your Cloud OBS plan isn't active.", code: "plan_required" },
    ],
    [
      { ok: false, reason: "stream_key_not_granted" },
      409,
      { error: "Connect Twitch in StreamWizard first", code: "stream_key_not_granted" },
    ],
    [
      { ok: false, reason: "not_configured" },
      503,
      { error: "Starting Cloud OBS is not available right now", code: "not_configured" },
    ],
    [{ ok: false, reason: "failed" }, 503, { error: "Could not start Cloud OBS", code: "failed" }],
  ] as const)("%o is a %i", async (result, status, body) => {
    start.mockResolvedValue(result);
    expect(await answerOf(await call("POST", "/cloud-obs/start"))).toEqual([status, body]);
    expect(start).toHaveBeenCalledWith(USER_A);
  });
});

describe("POST /api/live/cloud-obs/session", () => {
  const wsUrl = "wss://node.example.test/obs/instances/i1/ws?ticket=t1";
  test.each([
    [{ ok: true, wsUrl }, 200, { wsUrl }],
    [WAIT, 429, { error: "rate_limited" }],
    [{ ok: false, reason: "no_instance" }, 404, { error: "no_instance" }],
    [{ ok: false, reason: "not_running" }, 409, { error: "not_running" }],
    [
      { ok: false, reason: "plan_required" },
      403,
      { error: "Your Cloud OBS plan isn't active.", code: "plan_required" },
    ],
    [{ ok: false, reason: "not_configured" }, 503, { error: "not_configured" }],
    [{ ok: false, reason: "obs_unreachable" }, 502, { error: "obs_unreachable" }],
    [{ ok: false, reason: "failed" }, 500, { error: "failed" }],
  ] as const)("%o is a %i", async (result, status, body) => {
    session.mockResolvedValue(result);
    expect(await answerOf(await call("POST", "/cloud-obs/session"))).toEqual([status, body]);
    expect(session).toHaveBeenCalledWith(USER_A);
  });
});

const ROUTES = [
  ["GET", "/regions"],
  ["GET", "/keys"],
  ["POST", "/sessions"],
  ["POST", "/sessions/0123456789abcdef/renew"],
  ["POST", "/sessions/0123456789abcdef/end"],
  ["GET", "/cloud-obs"],
  ["POST", "/cloud-obs/start"],
  ["POST", "/cloud-obs/session"],
  ["POST", "/ingest-sessions/reset-latency"],
] as const;

test.each(ROUTES)("%s %s is only for a signed-in user, and never cached", async (method, path) => {
  const res = await call(method, path, { user: null });
  expect(res.headers.get("Cache-Control")).toBe("no-store");
  expect(await answerOf(res)).toEqual([
    401,
    { error: "Unauthorized", message: "Please sign in to access this resource" },
  ]);
  expect(db.queries).toEqual([]);
  for (const spy of [start, state, session, list, reset]) expect(spy).not.toHaveBeenCalled();
  expect(failures).toEqual([]);
});

describe("what is counted of a call that fails", () => {
  const counted = async (res: Response) => {
    const [failure, ...more] = failures.splice(0);
    expect(more).toEqual([]);
    expect(failure).toMatchObject({ userId: USER_A, status: res.status });
    // Codes only: nothing from the request.
    expect(Object.keys(failure!).sort()).toEqual(["action", "reason", "status", "userId"]);
    return `${failure!.action} ${failure!.reason}`;
  };

  test("the action and why it was refused", async () => {
    list.mockResolvedValue({ ok: false, reason: "no_access" });
    expect(await counted(await call("GET", "/regions"))).toBe("regions no_access");
    start.mockResolvedValue({ ok: false, reason: "plan_required" });
    expect(await counted(await call("POST", "/cloud-obs/start"))).toBe("cloud_obs_start plan_required");
    expect(await counted(await create({}))).toBe("create key_required");
    expect(await counted(await create({ stream_key_id: unknownKey(1) }))).toBe("create invalid_key");
    expect(await counted(await create({ latency_ms: "x" }))).toBe("create bad_request");
    expect(await counted(await renew("00000000000000ff"))).toBe("renew not_found");
    expect(await counted(await renew("not-a-wire-id"))).toBe("renew not_found");
    expect(await counted(await call("POST", "/sessions/00000000000000ff/end"))).toBe("end not_found");
    db.failing.add("listActiveIngestKeysForUser");
    expect(await counted(await call("GET", "/keys"))).toBe("keys failed");
  });

  test("nothing of one that works", async () => {
    expect((await call("GET", "/keys")).status).toBe(200);
    await created();
    expect(failures).toEqual([]);
  });
});

test("no secret in a log, a report or an answer that isn't the phone's own session", async () => {
  const logged: unknown[] = [];
  const spies = (["log", "info", "warn", "error", "debug"] as const).map((level) =>
    spyOn(console, level).mockImplementation((...args) => void logged.push(args)),
  );
  const first = await created();
  const second = await created({ stream_key_id: KEY_A2 });
  const answers = [await renew(first.session_id), await create({}, { user: null }), await call("GET", "/keys")];
  for (const query of ["createLiveSession", "renewLiveSessionForUser", "endLiveSessionForUser"]) db.failing.add(query);
  answers.push(await create({ stream_key_id: KEY_A1 }), await renew(first.session_id));
  for (const spy of spies) spy.mockRestore();

  expect(logged.length).toBeGreaterThan(0);
  expect(reports.length).toBeGreaterThan(0);
  const bodies = await Promise.all(answers.map((res) => res.text()));
  const seen = Bun.inspect([logged, reports, failures, bodies], { depth: 10 });
  const hashes = [...db.keys.values()].map(({ hash }) => hash);
  for (const secret of [first.session_secret, second.session_secret, ...hashes]) expect(seen).not.toContain(secret);
});
