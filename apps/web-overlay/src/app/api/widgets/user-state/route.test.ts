import { afterAll, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { NextRequest } from "next/server";

/**
 * /api/widgets/user-state is called by sandboxed widget code with the widget's
 * own token, and by the overlay page with the scene's subscriber token. Widgets
 * write their own keys only: sys. keys belong to the server. The user always
 * comes from the token.
 */

const USER_ID = "22222222-2222-4222-8222-222222222222";
const SCENE_ID = "1111aaaa-1111-4111-8111-111111111111";
const ITEM_ID = "3333bbbb-3333-4333-8333-333333333333";
const SCENE_TOKEN = "ab".repeat(32);

let tokenCounter = 0;
/** A fresh token per request, so the per-token rate limit doesn't carry over. */
function freshToken() {
  tokenCounter++;
  return tokenCounter.toString(16).padStart(64, "c");
}

let writes: unknown[][];
let writeError: unknown;
let reported: string[];

const overlays = await import("@repo/supabase/queries/overlays/overlays");
const sentry = await import("@repo/sentry");
const { userStateService } = await import("@/lib/user-state-service");
const { POST } = await import("./route");

const write =
  (op: string) =>
  async (...args: unknown[]): Promise<never> => {
    writes.push([op, ...args]);
    if (writeError) throw writeError;
    return { value: 7, updatedAt: "2026-01-01T00:00:00Z" } as never;
  };

beforeAll(() => {
  spyOn(overlays, "getOverlaySceneBySubscriberToken").mockImplementation((async () => ({
    data: { id: "scene-1", user_id: USER_ID },
    error: null,
  })) as never);
  spyOn(overlays, "getOverlayItemWidgetAuth").mockImplementation((async (_client: unknown, itemId: string, sceneId: string) => ({
    data:
      itemId === ITEM_ID && sceneId === SCENE_ID
        ? { id: itemId, type: "custom_widget", scene: { id: sceneId, user_id: USER_ID, subscriber_token: SCENE_TOKEN } }
        : null,
    error: null,
  })) as never);
  spyOn(sentry, "reportError").mockImplementation((_error: unknown, context: string) => void reported.push(context));
  spyOn(userStateService, "set").mockImplementation(write("set"));
  spyOn(userStateService, "increment").mockImplementation(write("increment"));
  spyOn(userStateService, "delete").mockImplementation(write("delete"));
});

afterAll(() => {
  mock.restore();
});

beforeEach(() => {
  writes = [];
  writeError = null;
  reported = [];
});

function post(body: unknown, token = freshToken()) {
  return POST(
    new NextRequest("https://overlay.test/api/widgets/user-state", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

describe("POST /api/widgets/user-state", () => {
  test("writes for the token's user, whatever user the body names", async () => {
    const bodies = [
      { key: "deaths", value: { n: 1 }, user_id: "someone-else", userId: "someone-else" },
      { op: "increment", key: "deaths", value: 2 },
      { op: "delete", key: "deaths" },
    ];
    for (const body of bodies) {
      const res = await post(body);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true, value: 7, updatedAt: "2026-01-01T00:00:00Z" });
    }
    expect(writes).toEqual([
      ["set", USER_ID, "deaths", { n: 1 }],
      ["increment", USER_ID, "deaths", 2],
      ["delete", USER_ID, "deaths"],
    ]);
  });

  test("a widget's own token writes for the scene's owner, and only while it matches the scene token", async () => {
    const { deriveWidgetSessionToken } = await import("@repo/schemas/widgets/session-token");
    const current = (await deriveWidgetSessionToken(SCENE_TOKEN, SCENE_ID, ITEM_ID))!;
    const stale = (await deriveWidgetSessionToken("cd".repeat(32), SCENE_ID, ITEM_ID))!;

    expect((await post({ op: "increment", key: "deaths", value: 1 }, current)).status).toBe(200);
    expect((await post({ op: "increment", key: "deaths", value: 1 }, stale)).status).toBe(403);
    expect((await post({ op: "increment", key: "deaths", value: 1 }, `${current}0`)).status).toBe(403);
    expect((await post({ key: "sys.stream_id", value: 1 }, current)).status).toBe(403);
    expect(writes).toEqual([["increment", USER_ID, "deaths", 1]]);
  });

  test("refuses sys. keys for every operation, as server-only", async () => {
    for (const op of ["set", "increment", "delete"]) {
      const res = await post({ op, key: "sys.stream_id", value: 1 });
      expect(res.status).toBe(403);
      expect((await res.json()).error).toContain("written by the server only");
    }
    expect(writes).toEqual([]);
  });

  test("refuses keys outside a-z, 0-9 and _, and past 64 characters", async () => {
    for (const key of ["", "Deaths", "a.b", " sys.stream_id", "a-b", "k".repeat(65)]) {
      expect((await post({ key, value: 1 })).status).toBe(400);
    }
    expect(writes).toEqual([]);
  });

  test("refuses an unknown operation, a missing value, a value over the cap and a non-numeric increment", async () => {
    expect((await post({ op: "replace", key: "deaths", value: 1 })).status).toBe(400);
    expect((await post({ key: "deaths" })).status).toBe(400);
    expect((await post({ key: "deaths", value: "x".repeat(8192) })).status).toBe(413);
    expect((await post({ op: "increment", key: "deaths", value: "1" })).status).toBe(400);
    expect(writes).toEqual([]);
  });

  test("refuses a body without fields", async () => {
    for (const body of [null, 7, "deaths", []]) expect((await post(body)).status).toBe(400);
    expect(writes).toEqual([]);
    expect(reported).toEqual([]);
  });

  test("answers 429 once the token is over the limit", async () => {
    const token = freshToken();
    for (let i = 0; i < 60; i++) expect((await post({ key: "deaths", value: i }, token)).status).toBe(200);
    expect((await post({ key: "deaths", value: 0 }, token)).status).toBe(429);
    expect(writes).toHaveLength(60);
  });

  test("a missing, malformed or over-limit token is answered without reading the body", async () => {
    const spent = freshToken();
    for (let i = 0; i < 60; i++) await post({ key: "deaths", value: 1 }, spent);
    writes = [];

    const cases: [authorization: string | null, status: number][] = [
      [null, 400],
      ["Bearer not-a-token", 403],
      [`Bearer ${spent}`, 429],
    ];
    for (const [authorization, status] of cases) {
      const request = new NextRequest("https://overlay.test/api/widgets/user-state", {
        method: "POST",
        headers: authorization ? { authorization } : {},
        body: JSON.stringify({ key: "deaths", value: 1 }),
      });
      const read = spyOn(request, "text");
      expect((await POST(request)).status).toBe(status);
      expect(read).not.toHaveBeenCalled();
    }
    expect(writes).toEqual([]);
  });

  test("passes on a refused operation's message, and hides and reports any other failure", async () => {
    writeError = { code: "22023", message: "value is not a number" };
    const refused = await post({ op: "increment", key: "deaths", value: 1 });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({ error: "value is not a number" });
    expect(reported).toEqual([]);

    writeError = new Error("connection refused");
    const failed = await post({ key: "deaths", value: 1 });
    expect(failed.status).toBe(500);
    expect(await failed.json()).toEqual({ error: "Failed to save state" });
    expect(reported).toEqual(["api/widgets/user-state: write"]);
  });
});
