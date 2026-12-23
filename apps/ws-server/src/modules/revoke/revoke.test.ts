import { beforeEach, describe, expect, mock, test } from "bun:test";
import type { ServerWebSocket } from "bun";
import type { ConnectionData } from "@/types/connections";

/**
 * Sockets used to be checked only at upgrade: resetting an overlay key or
 * deleting a scene left sockets opened with the old subscriber_token in the
 * room, still receiving events. revoke.ts tracks them and closes the ones
 * whose credential no longer maps to the same user, or whose user signed out.
 */

const USER = "user-1";
let liveTokens: Map<string, string>;
let queries: string[][];
/** The element types in each overlay; none unless a test says so. */
let elements: Map<string, string[]>;
let liveSessions: string[] | Error;
let sessionQueries: string[][];

mock.module("@repo/supabase", () => ({ supabase: {} }));
mock.module("@repo/sentry", () => ({ reportError: () => {} }));
// Mocks are process-wide in bun test, so keep every export auth.ts links against.
mock.module("@repo/supabase/queries/overlays/overlays", () => ({
  getOverlayRoom: async () => ({ data: null }),
  selectOverlayRooms: async (_client: unknown, tokens: string[]) => {
    queries.push(tokens);
    const items = (t: string) => (elements.get(t) ?? []).map((type) => ({ type, widget_id: null }));
    return {
      data: tokens
        .filter((t) => liveTokens.has(t))
        .map((t) => ({ id: `scene-${t}`, subscriber_token: t, user_id: liveTokens.get(t)!, items: items(t) })),
      error: null,
    };
  },
}));
mock.module("@repo/supabase/queries/auth/sessions", () => ({
  listLiveAuthSessions: async (_client: unknown, ids: string[]) => {
    sessionQueries.push(ids);
    if (liveSessions instanceof Error) throw liveSessions;
    // As the API does: 1000 rows at most, without saying there were more.
    return ids.filter((id) => (liveSessions as string[]).includes(id)).slice(0, 1000);
  },
}));

const { revokeUser, sweepCredentials, trackCredentialSocket, untrackCredentialSocket, REVOKED_CLOSE_CODE } =
  await import("./revoke");
const { shouldReceive } = await import("@/modules/rooms/rooms");

type FakeSocket = ServerWebSocket<ConnectionData> & { closedWith: number | null };

function socket(kind: "scene" | "session", token: string, userId = USER, sessionId?: string): FakeSocket {
  const ws = {
    data: { role: "subscriber", userId, channels: new Set(), connectedAt: 0, connId: token, credential: { kind, token, sessionId } },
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
    elements = new Map();
    liveSessions = [];
    sessionQueries = [];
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

  test("the sweep re-checks every user's overlay sockets in one query and leaves others alone", async () => {
    liveTokens.set("a-live", "user-a");
    const live = open(socket("scene", "a-live", "user-a"));
    const deleted = open(socket("scene", "b-deleted-scene", "user-b"));
    const other = open(socket("session", "jwt", "user-c"));

    expect(await sweepCredentials()).toBe(1);
    expect(queries).toHaveLength(1);
    expect(deleted.closedWith).toBe(REVOKED_CLOSE_CODE);
    expect(live.closedWith).toBeNull();
    expect(other.closedWith).toBeNull();
  });

  test("signing out closes the dashboard sockets of that sign-in, not those on another device", async () => {
    liveSessions = ["phone"];
    const tabs = [open(socket("session", "jwt-1", USER, "laptop")), open(socket("session", "jwt-2", USER, "laptop"))];
    const phone = open(socket("session", "jwt-3", USER, "phone"));

    expect(await sweepCredentials()).toBe(2);
    expect(tabs.map((ws) => ws.closedWith)).toEqual([REVOKED_CLOSE_CODE, REVOKED_CLOSE_CODE]);
    expect(phone.closedWith).toBeNull();
    expect(sessionQueries).toEqual([["laptop", "phone"]]);
  });

  test("more dashboards than one answer can hold all stay open", async () => {
    liveSessions = Array.from({ length: 1200 }, (_, i) => `session-${i}`);
    const dashboards = liveSessions.map((id) => open(socket("session", `jwt-${id}`, USER, id)));
    expect(await sweepCredentials()).toBe(0);
    expect(dashboards.every((ws) => ws.closedWith === null)).toBe(true);
  });

  test("when the sign-ins can't be looked up, dashboard sockets stay and overlays are still checked", async () => {
    liveSessions = new Error("db down");
    const dashboard = open(socket("session", "jwt", USER, "laptop"));
    const deleted = open(socket("scene", "deleted-scene"));

    expect(await sweepCredentials()).toBe(1);
    expect(dashboard.closedWith).toBeNull();
    expect(deleted.closedWith).toBe(REVOKED_CLOSE_CODE);
  });

  test("an overlay that is open gets the events of a widget added since", async () => {
    liveTokens.set("key", USER);
    elements.set("key", ["text_widget"]);
    const ws = open(socket("scene", "key"));
    await sweepCredentials();
    expect(shouldReceive(ws, "channel.chat.message")).toBe(false);

    elements.set("key", ["text_widget", "chat_widget"]);
    await sweepCredentials();
    expect(shouldReceive(ws, "channel.chat.message")).toBe(true);
    expect(shouldReceive(ws, "automod.message.hold")).toBe(false);
    expect(ws.closedWith).toBeNull();
  });

  test("a failed lookup closes nothing", async () => {
    const ws = open(socket("scene", "key"));
    mock.module("@repo/supabase/queries/overlays/overlays", () => ({
      getOverlayRoom: async () => ({ data: null }),
      selectOverlayRooms: async () => ({ data: null, error: new Error("db down") }),
    }));
    expect(await sweepCredentials()).toBe(0);
    expect(ws.closedWith).toBeNull();
  });
});
