import { beforeEach, describe, expect, mock, test } from "bun:test";
import type { ServerWebSocket } from "bun";
import type { ConnectionData } from "@/types/connections";

/**
 * Sockets used to be checked only at upgrade: resetting an overlay key or
 * deleting a scene left sockets opened with the old subscriber_token in the
 * room, still receiving events. revoke.ts tracks them and closes the ones
 * whose credential no longer maps to the same user.
 */

const USER = "user-1";
let liveTokens: Map<string, string>;
let queries: string[][];

/** Session token -> what supabase.auth.getUser answers. */
let authAnswers: Map<string, () => Promise<unknown>>;
let authCalls: string[];
mock.module("@repo/supabase", () => ({
  supabase: {
    auth: {
      getUser: (token: string) => {
        authCalls.push(token);
        return authAnswers.get(token)?.() ?? Promise.resolve({ data: { user: null }, error: null });
      },
    },
  },
}));
mock.module("@repo/sentry", () => ({ reportError: () => {} }));
// Mocks are process-wide in bun test, so keep every export auth.ts links against.
mock.module("@repo/supabase/queries/overlays/overlays", () => ({
  getOverlaySceneBySubscriberToken: async () => ({ data: null }),
  selectSceneOwnersByTokens: async (_client: unknown, tokens: string[]) => {
    queries.push(tokens);
    return {
      data: tokens.filter((t) => liveTokens.has(t)).map((t) => ({ subscriber_token: t, user_id: liveTokens.get(t)! })),
      error: null,
    };
  },
}));

const { sweepSessionCredentials, revokeUser, sweepSceneCredentials, trackCredentialSocket, untrackCredentialSocket, REVOKED_CLOSE_CODE } =
  await import("./revoke");

type FakeSocket = ServerWebSocket<ConnectionData> & { closedWith: number | null };

function socket(kind: "scene" | "session", token: string, userId = USER): FakeSocket {
  const ws = {
    data: { role: "subscriber", userId, channels: new Set(), connectedAt: 0, connId: token, credential: { kind, token } },
    closedWith: null as number | null,
    close(code: number) {
      ws.closedWith = code;
    },
  };
  return ws as unknown as FakeSocket;
}

const opened: FakeSocket[] = [];
function open(ws: FakeSocket): FakeSocket {
  trackCredentialSocket(ws);
  opened.push(ws);
  return ws;
}

describe("ws credential revocation", () => {
  beforeEach(() => {
    for (const ws of opened.splice(0)) untrackCredentialSocket(ws);
    liveTokens = new Map();
    queries = [];
    authAnswers = new Map();
    authCalls = [];
  });

  test("after a key reset, only sockets on the old key are closed", async () => {
    liveTokens.set("new-key", USER).set("other-scene", USER);
    const oldKey = open(socket("scene", "old-key"));
    const otherScene = open(socket("scene", "other-scene"));
    const dashboard = open(socket("session", "jwt"));

    expect(await revokeUser(USER, "scene")).toBe(1);
    expect(oldKey.closedWith).toBe(REVOKED_CLOSE_CODE);
    expect(otherScene.closedWith).toBeNull();
    expect(dashboard.closedWith).toBeNull();
  });

  test("a token that now belongs to someone else is closed too", async () => {
    liveTokens.set("key", "someone-else");
    const ws = open(socket("scene", "key"));
    expect(await revokeUser(USER, "scene")).toBe(1);
    expect(ws.closedWith).toBe(REVOKED_CLOSE_CODE);
  });

  test("session closes dashboard sockets only; all closes everything", async () => {
    liveTokens.set("key", USER);
    const overlay = open(socket("scene", "key"));
    const dashboard = open(socket("session", "jwt"));
    expect(await revokeUser(USER, "session")).toBe(1);
    expect(dashboard.closedWith).toBe(REVOKED_CLOSE_CODE);
    expect(overlay.closedWith).toBeNull();

    expect(await revokeUser(USER, "all")).toBe(1);
    expect(overlay.closedWith).toBe(REVOKED_CLOSE_CODE);
  });

  test("after a cluster bus outage, only sessions Supabase rejects are closed; network errors keep sockets", async () => {
    const ok = { data: { user: { id: USER } }, error: null };
    authAnswers.set("valid", async () => ok);
    authAnswers.set("revoked", async () => ({ data: { user: null }, error: { status: 403, message: "session not found" } }));
    authAnswers.set("down", async () => ({ data: { user: null }, error: { status: 0, message: "fetch failed" } }));
    authAnswers.set("throws", () => Promise.reject(new Error("boom")));
    authAnswers.set("other-user", async () => ok);

    const overlay = open(socket("scene", "key"));
    const valid = open(socket("session", "valid"));
    const validTab2 = open(socket("session", "valid"));
    const revoked = open(socket("session", "revoked"));
    const revokedTab2 = open(socket("session", "revoked"));
    const down = open(socket("session", "down"));
    const throws = open(socket("session", "throws"));
    const foreign = open(socket("session", "other-user", "user-2"));

    expect(await sweepSessionCredentials()).toBe(3);
    expect(revoked.closedWith).toBe(REVOKED_CLOSE_CODE);
    expect(revokedTab2.closedWith).toBe(REVOKED_CLOSE_CODE);
    expect(foreign.closedWith).toBe(REVOKED_CLOSE_CODE);
    for (const ws of [overlay, valid, validTab2, down, throws]) expect(ws.closedWith).toBeNull();
    // One lookup per distinct token, none for overlays.
    expect(authCalls.sort()).toEqual(["down", "other-user", "revoked", "throws", "valid"]);
  });

  test("the session sweep runs at most 5 lookups at once", async () => {
    let inFlight = 0;
    let peak = 0;
    for (let i = 0; i < 12; i++) {
      authAnswers.set(`t${i}`, async () => {
        peak = Math.max(peak, ++inFlight);
        await new Promise((r) => setTimeout(r, 2));
        inFlight--;
        return { data: { user: { id: USER } }, error: null };
      });
      open(socket("session", `t${i}`));
    }
    expect(await sweepSessionCredentials()).toBe(0);
    expect(peak).toBe(5);
  });

  test("the sweep re-checks every user's overlay sockets in one query and leaves others alone", async () => {
    liveTokens.set("a-live", "user-a");
    const live = open(socket("scene", "a-live", "user-a"));
    const deleted = open(socket("scene", "b-deleted-scene", "user-b"));
    const other = open(socket("session", "jwt", "user-c"));

    expect(await sweepSceneCredentials()).toBe(1);
    expect(queries).toHaveLength(1);
    expect(deleted.closedWith).toBe(REVOKED_CLOSE_CODE);
    expect(live.closedWith).toBeNull();
    expect(other.closedWith).toBeNull();
  });

  test("a failed lookup closes nothing", async () => {
    const ws = open(socket("scene", "key"));
    mock.module("@repo/supabase/queries/overlays/overlays", () => ({
      getOverlaySceneBySubscriberToken: async () => ({ data: null }),
      selectSceneOwnersByTokens: async () => ({ data: null, error: new Error("db down") }),
    }));
    expect(await sweepSceneCredentials()).toBe(0);
    expect(ws.closedWith).toBeNull();
  });
});
