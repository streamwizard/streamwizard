import { supabase } from "@repo/supabase";
import { listLiveAuthSessions } from "@repo/supabase/queries/auth/sessions";
import { selectLinkedIngestNodeIds } from "@repo/supabase/queries/ingest/nodes";
import { selectOverlayRooms } from "@repo/supabase/queries/overlays/overlays";
import { reportError } from "@repo/sentry";
import type { RevokeRequest } from "@repo/schemas/ws-server";
import type { ServerWebSocket } from "bun";
import { getBotSockets } from "@/modules/monitor/broadcast";
import { overlaySocket, type OverlayRoom } from "@/modules/rooms/overlay-events";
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
 * - A round over every socket once a minute (jobs.ts): scene tokens, for
 *   whatever the explicit calls missed, the sign-in sessions of dashboard
 *   sockets, which is how signing out ends them, and the ingest nodes, which
 *   lose their socket when they are deleted or their key is revoked.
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

/** Tokens or sessions per query. The API returns 1000 rows at most, so a bigger question could lose some. */
const LOOKUP_CHUNK = 100;

/**
 * Closes scene-token sockets whose token no longer exists or now belongs to
 * someone else, and gives the others the events of the widgets their overlay
 * has now. One query per 100 distinct tokens. Returns how many closed.
 */
async function checkSceneSockets(sockets: ServerWebSocket<ConnectionData>[]): Promise<number> {
  const scene = sockets.filter((ws) => ws.data.credential?.kind === "scene");
  if (scene.length === 0) return 0;

  const tokens = [...new Set(scene.map((ws) => ws.data.credential!.token))];
  const overlays = new Map<string, OverlayRoom>();
  for (let i = 0; i < tokens.length; i += LOOKUP_CHUNK) {
    const { data, error } = await selectOverlayRooms(supabase, tokens.slice(i, i + LOOKUP_CHUNK));
    // A failed lookup must not look like "every token is gone".
    if (error) throw error;
    for (const overlay of data ?? []) overlays.set(overlay.subscriber_token, overlay);
  }

  const kept: [ServerWebSocket<ConnectionData>, OverlayRoom][] = [];
  for (const ws of scene) {
    const overlay = overlays.get(ws.data.credential!.token);
    if (overlay?.user_id === ws.data.userId) kept.push([ws, overlay]);
    else close(ws);
  }
  for (const [ws, overlay] of kept) ws.data.overlay = await overlaySocket(overlay, ws.data.overlay);
  return scene.length - kept.length;
}

/** Closes dashboard sockets whose user signed out of the session they were opened with. Returns how many closed. */
async function closeSignedOutSockets(sockets: ServerWebSocket<ConnectionData>[]): Promise<number> {
  const dashboard = sockets.filter((ws) => ws.data.credential?.sessionId);
  if (dashboard.length === 0) return 0;

  const ids = [...new Set(dashboard.map((ws) => ws.data.credential!.sessionId!))];
  const live = new Set<string>();
  for (let i = 0; i < ids.length; i += LOOKUP_CHUNK) {
    for (const id of await listLiveAuthSessions(supabase, ids.slice(i, i + LOOKUP_CHUNK))) live.add(id);
  }
  const signedOut = dashboard.filter((ws) => !live.has(ws.data.credential!.sessionId!));
  for (const ws of signedOut) close(ws);
  return signedOut.length;
}

/** False once an ingest node was deleted or its key was revoked. A read that fails refuses nobody. */
export async function isIngestNodeLinked(nodeId: string): Promise<boolean> {
  try {
    return (await selectLinkedIngestNodeIds(supabase, [nodeId])).includes(nodeId);
  } catch (error) {
    reportError(error, "ws-server.ingest-node-check", { nodeId });
    return true;
  }
}

/** Closes the sockets of the ingest nodes that `gone` names. Returns how many closed. */
export function closeNodeSockets(gone: (nodeId: string) => boolean): number {
  let closed = 0;
  for (const ws of getBotSockets().values()) {
    if (!ws.data.ingestNodeId || !gone(ws.data.ingestNodeId)) continue;
    ws.close(REVOKED_CLOSE_CODE, "node revoked");
    closed++;
  }
  return closed;
}

async function closeUnlinkedNodes(): Promise<number> {
  const ids = new Set([...getBotSockets().values()].flatMap((ws) => ws.data.ingestNodeId ?? []));
  if (ids.size === 0) return 0;
  const linked = await selectLinkedIngestNodeIds(supabase, [...ids]);
  return closeNodeSockets((nodeId) => ids.has(nodeId) && !linked.includes(nodeId));
}

export async function revokeUser(userId: string, scope: RevokeScope): Promise<number> {
  const sockets = [...(socketsByUser.get(userId) ?? [])];
  if (scope === "scene") return checkSceneSockets(sockets);

  let closed = 0;
  for (const ws of sockets) {
    if (scope === "all" || ws.data.credential?.kind === "session") {
      close(ws);
      closed++;
    }
  }
  return closed;
}

/** The minute's round over every socket. A check that fails closes nothing, and the others still run. */
export async function sweepCredentials(): Promise<number> {
  const sockets = [...socketsByUser.values()].flatMap((set) => [...set]);
  let closed = 0;
  for (const check of [checkSceneSockets, closeSignedOutSockets, closeUnlinkedNodes]) {
    try {
      closed += await check(sockets);
    } catch (error) {
      reportError(error, "ws-server.revoke-sweep");
    }
  }
  return closed;
}
