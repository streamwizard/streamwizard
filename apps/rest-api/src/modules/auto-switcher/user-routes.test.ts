import { afterAll, beforeAll, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import { Hono } from "hono";
import type { AutoSwitcherConfigRow } from "@repo/supabase/queries/irl/auto-switcher";

// /api/auto-switcher (SWIRL-491) through Hono, with the Supabase queries and the
// ws-server push mocked. The user id comes from the token only.

const USER = "0e0e0000-0000-4000-8000-0000000000a1";

let rows: Map<string, Partial<AutoSwitcherConfigRow>>;
let updates: { userId: string; values: unknown }[];
let pushes: { userId: string; type: string }[];
let pushFails: boolean;
let updateError: { message: string } | null;
let signedIn: { id: string } | null;
/** An active Cloud OBS plan. */
let hasPlan: boolean;
let planLookupFails: boolean;
/** Writes that find the row changed since it was read (another save in between). */
let staleWrites: number;

mock.module("@/env", () => ({ env: {} }));
mock.module("@repo/supabase", () => ({ supabase: {} }));
// Spread the real exports: bun shares module mocks across test files.
const realSentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({ ...realSentry, reportError: () => {} }));
const realQueries = await import("@repo/supabase/queries/irl/auto-switcher");
let clock = 0;
function update(_c: unknown, userId: string, values: Partial<AutoSwitcherConfigRow>, ifUpdatedAt?: string) {
  updates.push({ userId, values });
  const current = rows.get(userId);
  if (updateError) return Promise.resolve({ data: null, error: updateError });
  if (current && ifUpdatedAt && staleWrites > 0) {
    staleWrites--;
    current.updated_at = `t${++clock}`;
  }
  if (!current || (ifUpdatedAt && ifUpdatedAt !== current.updated_at)) return Promise.resolve({ data: null, error: null });
  const next = { ...current, ...values, updated_at: `t${++clock}` };
  rows.set(userId, next);
  return Promise.resolve({ data: next, error: null });
}
mock.module("@repo/supabase/queries/irl/auto-switcher", () => ({
  ...realQueries,
  selectAutoSwitcherConfig: async (_c: unknown, userId: string) => ({ data: rows.get(userId) ?? null, error: null }),
  updateAutoSwitcherPreset: update,
  updateSceneOverride: update,
}));
const realSubscriptions = await import("@repo/supabase/queries/subscriptions/subscriptions");
mock.module("@repo/supabase/queries/subscriptions/subscriptions", () => ({
  ...realSubscriptions,
  usersWithActiveSubscription: async (_c: unknown, userIds: string[], productId: string) => {
    if (planLookupFails) throw new Error("db down");
    return new Set(hasPlan && productId === "cloud_obs" ? userIds : []);
  },
}));
const wsServer = await import("@/lib/ws-server");
const pushSpy = spyOn(wsServer, "postInternalBroadcast").mockImplementation(async (userId, type) => {
  pushes.push({ userId, type });
  if (pushFails) throw new Error("ws-server down");
});
afterAll(() => pushSpy.mockRestore());

let app: Hono;
let resetLimits: () => void;

beforeAll(async () => {
  const mod = await import("./user-routes");
  resetLimits = mod.resetUserSwitcherLimits;
  app = new Hono();
  // Stands in for supabaseMiddleware(): getUser() returns `signedIn`.
  app.use("/api/auto-switcher/*", async (c, next) => {
    c.set("supabase", {
      auth: {
        getUser: async () =>
          signedIn ? { data: { user: signedIn }, error: null } : { data: { user: null }, error: { status: 401, code: "bad_jwt" } },
      },
    } as never);
    await next();
  });
  app.route("/api/auto-switcher", mod.userAutoSwitcherRoutes);
});

beforeEach(() => {
  resetLimits();
  rows = new Map([
    [
      USER,
      {
        user_id: USER,
        enabled: true,
        preset: "city",
        custom_settings: null,
        live_scenes: [{ uuid: "s-irl", name: "IRL" }],
        scene_model: "two",
        scene_offline_uuid: "s-brb",
        scene_offline_name: "BRB",
        override_scene_uuid: null,
        override_scene_name: null,
        override_expires_at: null,
        updated_at: "t0",
      },
    ],
  ]);
  staleWrites = 0;
  updates = [];
  pushes = [];
  pushFails = false;
  updateError = null;
  signedIn = { id: USER };
  hasPlan = true;
  planLookupFails = false;
});

const call = (method: string, path: string, body?: unknown) =>
  app.request(`/api/auto-switcher${path}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

describe("GET /api/auto-switcher", () => {
  it("answers the read model, never cached", async () => {
    const res = await call("GET", "");
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const body = await res.json();
    expect(body).toMatchObject({ setup: "on", place: "city", frozen_s: 3, scenes: { offline: { uuid: "s-brb", name: "BRB" } } });
  });

  it("no row yet is setup none, not a 404", async () => {
    rows.clear();
    const res = await call("GET", "");
    expect(res.status).toBe(200);
    expect((await res.json()).setup).toBe("none");
  });

  it("401 without a user, not cached either", async () => {
    signedIn = null;
    const res = await call("GET", "");
    expect(res.status).toBe(401);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });

  it("rate limits reads per user", async () => {
    for (let i = 0; i < 30; i++) expect((await call("GET", "")).status).toBe(200);
    const res = await call("GET", "");
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).not.toBeNull();
  });
});

describe("PUT /place and /frozen-time", () => {
  it("writes only the place, the custom values and the old columns that follow, of the token's user, pushes and answers the new view", async () => {
    const res = await call("PUT", "/frozen-time", { frozen_s: 9 });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ place: "city", frozen_s: 9, place_frozen_s: 3 });
    expect(updates).toHaveLength(1);
    expect(updates[0]!.userId).toBe(USER);
    expect(Object.keys(updates[0]!.values as object).sort()).toEqual(
      ["advanced_thresholds", "custom_settings", "mode", "preset", "sensitivity_preset"],
    );
    // the old TypeScript switcher reads only the old columns: 9 s frozen there too.
    expect(updates[0]!.values).toMatchObject({
      mode: "advanced",
      advanced_thresholds: { bitrate_trigger_polls: 9, offline_timeout_seconds: 13 },
    });
    expect(pushes).toEqual([{ userId: USER, type: "streamwizard.auto_switcher_config" }]);

    const place = await call("PUT", "/place", { place: "remote" });
    expect(await place.json()).toMatchObject({ place: "remote", frozen_s: 6, place_frozen_s: null });
  });

  it("a failed push does not fail the save", async () => {
    pushFails = true;
    const res = await call("PUT", "/place", { place: "fixed" });
    expect(res.status).toBe(200);
    expect(rows.get(USER)!.preset).toBe("fixed");
  });

  it("refuses bad bodies, also a user id in the body", async () => {
    expect((await call("PUT", "/frozen-time", { frozen_s: 0 })).status).toBe(400);
    expect((await call("PUT", "/frozen-time", { frozen_s: 61 })).status).toBe(400);
    expect((await call("PUT", "/frozen-time", { frozen_s: 2.5 })).status).toBe(400);
    expect((await call("PUT", "/place", { place: "custom" })).status).toBe(400);
    expect((await call("PUT", "/place", { place: "city", user_id: "someone-else" })).status).toBe(400);
    expect(updates).toHaveLength(0);
  });

  it("clear answers for no row, switcher off and no own values", async () => {
    expect(await (await call("PUT", "/place", { place: "own" })).json()).toEqual({ error: "no_own_values" });
    rows.get(USER)!.enabled = false;
    const off = await call("PUT", "/place", { place: "city" });
    expect(off.status).toBe(409);
    expect(await off.json()).toEqual({ error: "switcher_off" });
    rows.clear();
    const none = await call("PUT", "/frozen-time", { frozen_s: 5 });
    expect(none.status).toBe(404);
    expect(await none.json()).toEqual({ error: "no_setup" });
    expect(updates).toHaveLength(0);
  });

  it("writes only over the row it read: once more after a change in between, then 409", async () => {
    staleWrites = 1;
    const res = await call("PUT", "/frozen-time", { frozen_s: 9 });
    expect(res.status).toBe(200);
    expect(updates).toHaveLength(2);
    staleWrites = 2;
    const conflict = await call("PUT", "/place", { place: "remote" });
    expect(conflict.status).toBe(409);
    expect((await conflict.json()).error).toBe("changed");
    expect(rows.get(USER)!.preset).toBe("custom");
    expect(pushes).toHaveLength(1);
  });

  it("a failed write is a 500", async () => {
    updateError = { message: "db down" };
    const res = await call("PUT", "/place", { place: "city" });
    expect(res.status).toBe(500);
    expect(pushes).toHaveLength(0);
  });
});

describe("hold", () => {
  it("holds a scene until released, and releases", async () => {
    const res = await call("PUT", "/hold", { scene_uuid: "s-cam", scene_name: "Cam 2" });
    expect(res.status).toBe(200);
    expect((await res.json()).hold).toEqual({ scene_uuid: "s-cam", scene_name: "Cam 2", expires_at: null });
    expect(pushes).toHaveLength(1);
    const released = await call("DELETE", "/hold");
    expect((await released.json()).hold).toBeNull();
    expect(rows.get(USER)!.override_scene_uuid).toBeNull();
  });

  it("a timed hold gets an expiry", async () => {
    const before = Date.now();
    const body = await (await call("PUT", "/hold", { scene_uuid: "s-cam", scene_name: null, duration_minutes: 5 })).json();
    expect(Date.parse(body.hold.expires_at)).toBeGreaterThanOrEqual(before + 5 * 60_000);
  });

  it("no hold while off; a release still works then", async () => {
    rows.get(USER)!.enabled = false;
    expect((await call("PUT", "/hold", { scene_uuid: "s-cam", scene_name: null })).status).toBe(409);
    expect((await call("DELETE", "/hold")).status).toBe(200);
  });

  it("refuses a bad hold body", async () => {
    expect((await call("PUT", "/hold", { scene_uuid: "", scene_name: null })).status).toBe(400);
    expect((await call("PUT", "/hold", { scene_name: null })).status).toBe(400);
  });

  it("rate limits writes per user, before the body is read", async () => {
    for (let i = 0; i < 30; i++) expect((await call("DELETE", "/hold")).status).toBe(200);
    expect((await call("PUT", "/hold", { scene_uuid: "s-cam", scene_name: null })).status).toBe(429);
    const bad = await call("PUT", "/place", { nonsense: true });
    expect(bad.status).toBe(429);
    expect(bad.headers.get("Cache-Control")).toBe("no-store");
  });
});

describe("without an active plan", () => {
  it("changes nothing, but still shows the settings and releases a hold", async () => {
    hasPlan = false;
    const writes: [string, unknown][] = [
      ["/place", { place: "move" }],
      ["/frozen-time", { frozen_s: 5 }],
      ["/hold", { scene_uuid: "s-irl", scene_name: "IRL" }],
    ];
    for (const [path, body] of writes) {
      const res = await call("PUT", path, body);
      expect(res.status).toBe(403);
      expect((await res.json()).error).toBe("no_plan");
    }
    expect(updates).toEqual([]);
    expect((await call("GET", "")).status).toBe(200);
    expect((await call("DELETE", "/hold")).status).toBe(200);
  });

  it("a plan that can't be read is a failure to retry, not a missing plan", async () => {
    planLookupFails = true;
    expect((await call("PUT", "/place", { place: "move" })).status).toBe(500);
    expect((await call("PUT", "/hold", { scene_uuid: "s-irl", scene_name: "IRL" })).status).toBe(500);
    expect(updates).toEqual([]);
    expect((await call("DELETE", "/hold")).status).toBe(200);
  });
});
