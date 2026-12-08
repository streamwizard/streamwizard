import { supabase } from "@repo/supabase";
import { selectSceneOwnersByTokens } from "@repo/supabase/queries/overlays/overlays";
import { reportError } from "@repo/sentry";
import type { RevokeRequest } from "@repo/schemas/ws-server";
import type { ServerWebSocket } from "bun";
import type { ConnectionData } from "@/types/connections";

/**
 * Credential revocation for subscriber sockets.
 *
 * A token is only checked at upgrade. Resetting an overlay key or deleting a
 * scene changed the database, but sockets opened with the old subscriber_token
 * stayed in the room and kept receiving events for as long as they lived.
 * Every credentialed socket is tracked here by user, so it can be closed when
 * its credential stops being valid:
 *
 * - POST /internal/revoke (routes.ts), called by the apps right after
 *   a key reset, scene delete, ban or account deletion.
 * - A backstop sweep (jobs.ts) that re-checks every scene token once a
 *   minute, in one query, for whatever the explicit calls missed.
 */

export const REVOKED_CLOSE_CODE = 4001;

/** "scene": re-check overlay tokens; "session": dashboard JWTs; "all": both, no questions. */
export type RevokeScope = RevokeRequest["scope"];

const socketsByUser = new Map<string, Set<ServerWebSocket<ConnectionData>>>();

export function trackCredentialSocket(ws: ServerWebSocket<ConnectionData>): void {
  if (!ws.data.credential) return;
  const set = socketsByUser.get(ws.data.userId) ?? new Set();
  set.add(ws);
  socketsByUser.set(ws.data.userId, set);
}

export function untrackCredentialSocket(ws: ServerWebSocket<ConnectionData>): void {
  const set = socketsByUser.get(ws.data.userId);
  if (!set) return;
  set.delete(ws);
  if (set.size === 0) socketsByUser.delete(ws.data.userId);
}

function close(ws: ServerWebSocket<ConnectionData>): void {
  // The close handler in modules/connections/socket.ts does the room bookkeeping. Untrack now so a
  // second sweep before the close event lands doesn't count it twice.
  untrackCredentialSocket(ws);
  ws.close(REVOKED_CLOSE_CODE, "credential revoked");
}

const TOKEN_CHUNK = 100;

/**
 * Closes scene-token sockets whose token no longer exists or now belongs to
 * someone else. One query per 100 distinct tokens. Returns how many closed.
 */
async function closeStaleSceneSockets(sockets: ServerWebSocket<ConnectionData>[]): Promise<number> {
  const scene = sockets.filter((ws) => ws.data.credential?.kind === "scene");
  if (scene.length === 0) return 0;

  const tokens = [...new Set(scene.map((ws) => ws.data.credential!.token))];
  const owners = new Map<string, string>();
  for (let i = 0; i < tokens.length; i += TOKEN_CHUNK) {
    const { data, error } = await selectSceneOwnersByTokens(supabase, tokens.slice(i, i + TOKEN_CHUNK));
    // A failed lookup must not look like "every token is gone".
    if (error) throw error;
    for (const row of data ?? []) owners.set(row.subscriber_token, row.user_id);
  }

  let closed = 0;
  for (const ws of scene) {
    if (owners.get(ws.data.credential!.token) !== ws.data.userId) {
      close(ws);
      closed++;
    }
  }
  return closed;
}

export async function revokeUser(userId: string, scope: RevokeScope): Promise<number> {
  const sockets = [...(socketsByUser.get(userId) ?? [])];
  if (scope === "scene") return closeStaleSceneSockets(sockets);

  let closed = 0;
  for (const ws of sockets) {
    if (scope === "all" || ws.data.credential?.kind === "session") {
      close(ws);
      closed++;
    }
  }
  return closed;
}

const SESSION_CHECK_CONCURRENCY = 5;

/** "invalid" only when Supabase answered that the token is bad; a network or 5xx error is "unknown". */
async function sessionTokenState(token: string, userId: string): Promise<"valid" | "invalid" | "unknown"> {
  try {
    const { data, error } = await supabase.auth.getUser(token);
    if (error) {
      const status = (error as { status?: number }).status ?? 0;
      return status >= 400 && status < 500 ? "invalid" : "unknown";
    }
    return data.user?.id === userId ? "valid" : "invalid";
  } catch {
    return "unknown";
  }
}

/**
 * Re-checks every dashboard-session socket here, one getUser per distinct
 * token, 5 at a time, and closes only those Supabase rejects. For after a
 * cluster bus outage, when revokes may have been missed. A failed lookup must
 * not look like a revoked token: those sockets stay open. Returns how many closed.
 */
export async function sweepSessionCredentials(): Promise<number> {
  const byToken = new Map<string, ServerWebSocket<ConnectionData>[]>();
  for (const set of socketsByUser.values()) {
    for (const ws of set) {
      if (ws.data.credential?.kind !== "session") continue;
      const list = byToken.get(ws.data.credential.token) ?? [];
      list.push(ws);
      byToken.set(ws.data.credential.token, list);
    }
  }

  const tokens = [...byToken.keys()];
  let closed = 0;
  let next = 0;
  const worker = async () => {
    while (next < tokens.length) {
      const sockets = byToken.get(tokens[next++]!)!;
      // One token is one user; the socket's userId came from it at upgrade.
      if ((await sessionTokenState(sockets[0]!.data.credential!.token, sockets[0]!.data.userId)) !== "invalid") continue;
      for (const ws of sockets) {
        close(ws);
        closed++;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(SESSION_CHECK_CONCURRENCY, tokens.length) }, worker));
  return closed;
}

/** Backstop: re-check every scene-token socket on the server. */
export async function sweepSceneCredentials(): Promise<number> {
  try {
    return await closeStaleSceneSockets([...socketsByUser.values()].flatMap((set) => [...set]));
  } catch (error) {
    reportError(error, "ws-server.revoke-sweep");
    return 0;
  }
}
