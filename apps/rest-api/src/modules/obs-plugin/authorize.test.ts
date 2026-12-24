import { afterEach, beforeEach, describe, expect, it, setSystemTime, spyOn } from "bun:test";
import {
  addInstance,
  answer,
  call,
  create,
  type CreatedSession,
  db,
  end,
  feeds,
  INSTANCE_A,
  INSTANCE_A2,
  INSTANCE_B,
  INVALID_TOKEN,
  open,
  renew,
  reports,
  resetPluginApi,
  revokeInstance,
  tokenOf,
  unknownToken,
  USER_B,
} from "./plugin-api.fixture";

beforeEach(() => {
  resetPluginApi();
  setSystemTime(new Date("2026-11-26T11:00:00.000Z"));
});
afterEach(() => void setSystemTime());

const later = (milliseconds: number) => setSystemTime(new Date(Date.now() + milliseconds));
const SESSION = "/sessions/9f3c2a71e04b5d18";
const TOO_MANY = { status: 429, body: { error: "Too many attempts. Try again later." } };

async function expectTooMany(res: Promise<Response>, retryAfter: string): Promise<void> {
  expect((await res).headers.get("retry-after")).toBe(retryAfter);
  expect(await answer(res)).toEqual(TOO_MANY);
}

describe("the token", () => {
  it("401 without a read for a missing, malformed or wrong-scheme one", async () => {
    const token = tokenOf(INSTANCE_A);
    for (const auth of [
      null,
      token,
      `Basic ${token}`,
      `bearer ${token}`,
      `Bearer  ${token}`,
      `Bearer ${token}x`,
      `Bearer ${token.slice(0, -1)}`,
      `Bearer ${token.slice(5)}`,
      `Bearer swlx_${token.slice(5)}`,
      `Bearer ${token.slice(0, -1)}=`,
    ]) {
      expect(await answer(create(INSTANCE_A, { auth }))).toEqual(INVALID_TOKEN);
    }
    expect(db.reads.token).toBe(0);
  });

  it("the same 401 for an unknown and a revoked one, on every route; another instance goes on", async () => {
    const { session_id } = await open();
    revokeInstance(INSTANCE_A);
    for (const path of ["/sessions", `/sessions/${session_id}/renew`, `/sessions/${session_id}/end`]) {
      expect(await answer(call("POST", path, { auth: `Bearer ${tokenOf(INSTANCE_A)}` }))).toEqual(INVALID_TOKEN);
      expect(await answer(call("POST", path, { auth: unknownToken() }))).toEqual(INVALID_TOKEN);
    }
    await open(INSTANCE_A2);
  });

  it("is read on every call, so a revoked one stops at the next", async () => {
    await open();
    await open();
    expect(db.reads.token).toBe(2);
    revokeInstance(INSTANCE_A);
    expect((await create()).status).toBe(401);
    expect(db.reads.token).toBe(3);
  });

  it("a dead one is read once every 5 seconds", async () => {
    const auth = unknownToken();
    for (let i = 0; i < 5; i++) expect((await call("POST", "/sessions", { auth })).status).toBe(401);
    expect((await call("POST", `${SESSION}/renew`, { auth })).status).toBe(401);
    expect(db.reads.token).toBe(1);
    later(5_100);
    expect((await call("POST", "/sessions", { auth })).status).toBe(401);
    expect(db.reads.token).toBe(2);
  });
});

describe("calls a minute per instance", () => {
  it.each([
    ["create", 6, () => create()],
    ["renew", 10, () => renew("9f3c2a71e04b5d18")],
    ["end", 10, () => end("9f3c2a71e04b5d18")],
    ["feeds", 30, () => feeds()],
  ] as const)("%s: %i, then 429 before the read. Other instances go on", async (_call, limit, send) => {
    for (let i = 0; i < limit; i++) expect((await send()).status).not.toBe(429);
    later(20_000);
    const reads = db.reads.token;
    await expectTooMany(send(), "40");
    expect(db.reads.token).toBe(reads);
    await open(INSTANCE_A2);
    later(40_100);
    expect((await send()).status).not.toBe(429);
  });

  it("holds for calls at the same moment", async () => {
    const statuses = (await Promise.all(Array.from({ length: 20 }, () => create()))).map((res) => res.status);
    expect(statuses.filter((status) => status === 201)).toHaveLength(6);
    expect(statuses.filter((status) => status === 429)).toHaveLength(14);
  });
});

describe("calls a minute per address", () => {
  /** An OBS node: every cloud OBS on it calls from here. */
  const NODE_IP = "203.0.113.80";
  const unknownFrom = (path: string) =>
    call(path === "/feeds" ? "GET" : "POST", path, { auth: unknownToken(), ip: NODE_IP });
  /** Sends unknown tokens until the address has no calls left, and says how many that took. */
  async function useUp(path: string): Promise<number> {
    for (let sent = 0; ; sent++) {
      const { status } = await unknownFrom(path);
      if (status === 429) return sent;
      expect(status).toBe(401);
    }
  }
  const fromNode = { ip: NODE_IP };
  const NEW = "1a570000-0000-4000-8000-0000000000c1";

  it("120 with a token that doesn't work, then 429 before the read. Other addresses go on", async () => {
    expect(await useUp("/sessions")).toBe(120);
    expect(db.reads.token).toBe(120);
    await expectTooMany(unknownFrom("/sessions"), "10");
    expect(db.reads.token).toBe(120);
    await open();
  });

  it("an IPv6 address counts together with the rest of its /64", async () => {
    const from = (ip: string) => call("POST", "/sessions", { auth: unknownToken(), ip });
    for (let i = 1; i <= 120; i++) expect((await from(`2001:db8:1:2::${i.toString(16)}`)).status).toBe(401);
    expect((await from("2001:db8:1:2:ffff::1")).status).toBe(429);
    expect(db.reads.token).toBe(120);
    expect((await from("2001:db8:1:3::1")).status).toBe(401);
  });

  it("renewing and ending count together, apart from creating and listing", async () => {
    for (let i = 0; i < 60; i++) {
      expect((await unknownFrom(`${SESSION}/renew`)).status).toBe(401);
      expect((await unknownFrom(`${SESSION}/end`)).status).toBe(401);
    }
    await expectTooMany(unknownFrom(`${SESSION}/renew`), "10");
    await expectTooMany(unknownFrom(`${SESSION}/end`), "10");
    expect((await unknownFrom("/sessions")).status).toBe(401);
    expect((await unknownFrom("/feeds")).status).toBe(401);
    later(60_100);
    expect((await unknownFrom(`${SESSION}/end`)).status).toBe(401);
  });

  it("an instance whose token worked before isn't held back by them, also a day later", async () => {
    const { session_id } = await open();
    db.failing.add("tokens"); // so it can't be found that way either
    for (const wait of [0, 60 * 60_000, 22 * 60 * 60_000]) {
      later(wait);
      for (const path of ["/sessions", `${SESSION}/renew`, "/feeds"]) expect(await useUp(path)).toBe(120);
      expect((await renew(session_id, INSTANCE_A, NODE_IP)).status).toBe(200);
      expect((await feeds(INSTANCE_A, NODE_IP)).status).toBe(200);
    }
    expect((await end(session_id, INSTANCE_A, NODE_IP)).status).toBe(204);
    expect((await create(INSTANCE_A, fromNode)).status).toBe(201);
  });

  it("but still has its own limit, and stops as soon as it is revoked", async () => {
    await useUp("/sessions");
    for (let i = 0; i < 6; i++) expect((await create(INSTANCE_B, fromNode)).status).toBe(201);
    const reads = db.reads.token;
    expect((await create(INSTANCE_B, fromNode)).status).toBe(429);
    expect(db.reads.token).toBe(reads);

    await feeds(INSTANCE_A);
    await useUp("/feeds");
    revokeInstance(INSTANCE_A);
    expect((await feeds(INSTANCE_A, NODE_IP)).status).toBe(401);
  });

  it("a call with a token that works isn't counted", async () => {
    for (let i = 0; i < 119; i++) expect((await unknownFrom("/sessions")).status).toBe(401);
    expect((await create(INSTANCE_B, fromNode)).status).toBe(201);
    expect((await unknownFrom("/sessions")).status).toBe(401);
    expect((await unknownFrom("/sessions")).status).toBe(429);
  });

  describe("a token that is new to this replica, from an address without calls left", () => {
    it("works after all live tokens are read again, at most 10 seconds later", async () => {
      await useUp("/sessions");
      expect(db.reads.tokens).toBe(1);
      expect((await create(INSTANCE_B, fromNode)).status).toBe(201);

      later(3_000);
      addInstance(NEW, USER_B, "New PC");
      // The plugin waits as long as this says before its next try.
      await expectTooMany(create(NEW, fromNode), "7");
      later(7_000);
      const created = await create(NEW, fromNode);
      expect(created.status).toBe(201);
      const { session_id } = (await created.json()) as CreatedSession;
      expect((await end(session_id, NEW, NODE_IP)).status).toBe(204);
      expect(db.reads.tokens).toBe(2);
    });

    it("is told to come back when the address has calls again, if that is sooner", async () => {
      await unknownFrom("/sessions"); // the address's minute starts
      later(56_000);
      await useUp("/sessions");
      await expectTooMany(unknownFrom("/sessions"), "4");
    });

    it("they are read once every 10 seconds however many ask, one read at a time", async () => {
      await useUp("/sessions");
      for (const [wait, reads] of [
        [0, 1],
        [9_900, 1],
        [200, 2],
      ] as const) {
        later(wait);
        const answers = await Promise.all(Array.from({ length: 50 }, () => unknownFrom("/sessions")));
        expect(new Set(answers.map((res) => res.status))).toEqual(new Set([429]));
        expect(db.reads.tokens).toBe(reads);
      }
    });

    it("a revoked one isn't among them, and a read that fails is a 429, not a 401", async () => {
      revokeInstance(INSTANCE_B);
      await useUp("/sessions");
      const reads = db.reads.token;
      expect((await create(INSTANCE_B, fromNode)).status).toBe(429);
      expect(db.reads.token).toBe(reads);

      addInstance(NEW, USER_B, "New PC");
      later(10_100);
      db.failing.add("tokens");
      expect((await create(NEW, fromNode)).status).toBe(429);
      expect(reports.map((r) => r.context)).toEqual(["plugin-sessions.reload-tokens"]);
    });

    it("a read that takes over 2 seconds is given up, and the next one works", async () => {
      const timeUp = new AbortController();
      const timeout = spyOn(AbortSignal, "timeout").mockReturnValue(timeUp.signal);
      try {
        db.listTokens = (signal) =>
          new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
        const waiting = useUp("/sessions");
        while (db.reads.tokens === 0) await new Promise((tick) => setTimeout(tick, 0));
        expect(timeout).toHaveBeenCalledWith(2_000);
        timeUp.abort(new Error("timed out"));
        expect(await waiting).toBe(120);
        expect(reports.map((r) => r.context)).toEqual(["plugin-sessions.reload-tokens"]);
      } finally {
        timeout.mockRestore();
      }
      db.listTokens = null;
      later(10_100);
      expect((await create(INSTANCE_B, fromNode)).status).toBe(201);
      expect(db.reads.tokens).toBe(2);
    });
  });
});
