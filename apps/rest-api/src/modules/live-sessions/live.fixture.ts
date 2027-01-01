import { randomBytes } from "node:crypto";
import { mock, spyOn } from "bun:test";
import * as metrics from "@repo/metrics";
import * as sentry from "@repo/sentry";
import * as accountKeys from "@repo/supabase/queries/ingest/account-keys";
import * as userSessions from "@repo/supabase/queries/ingest/user-sessions";
import * as liveStatus from "@repo/supabase/queries/stream/live-status";
import * as liveSessions from "@repo/supabase/queries/ingest/live-sessions";
import type { LiveSessionInsert } from "@repo/supabase/queries/ingest/live-sessions";
import * as regions from "@repo/supabase/queries/ingest/regions";
import type { LiveIngestNodeRow } from "@repo/supabase/queries/ingest/regions";
import * as obsInstances from "@repo/supabase/queries/obs-nodes/instances";
import * as pluginSessions from "@repo/supabase/queries/obs-plugin/plugin-sessions";
import * as subscriptions from "@repo/supabase/queries/subscriptions/subscriptions";
import * as bans from "@repo/supabase/queries/users/banned-accounts";
import * as users from "@repo/supabase/queries/users/user";
import { Hono } from "hono";

// The /api/live routes on accounts, stream keys, ingest nodes and sessions in
// memory. For the tests of this folder: import this first, then the rest with
// await import().

process.env.TOKEN_ENCRYPTION_KEY ??= randomBytes(32).toString("hex");

export const ENDPOINTS = [{ host: "192.168.1.20", port: 7000 }];
const ENV = {
  LIVE_INGEST_ENDPOINTS: ENDPOINTS,
  LIVE_LATENCY_MS: 2000,
  LIVE_MAX_LATENCY_MS: 5000,
  LIVE_SESSION_LIFETIME_S: 86_400,
  LIVE_MIN_APP_VERSION: undefined as string | undefined,
};
/** What a test changes here is back at the next resetLive(). */
export const env = { ...ENV };
mock.module("@repo/supabase", () => ({ supabase: {} }));
mock.module("@/env", () => ({ env }));

export const userId = (n: number) => `0e0e0000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const USER_A = userId(1);
export const USER_B = userId(2);
/** User A has two keys and one that is off, user B has one. */
export const KEY_A1 = "4e440000-0000-4000-8000-0000000000a1";
export const KEY_A2 = "4e440000-0000-4000-8000-0000000000a2";
export const KEY_OFF = "4e440000-0000-4000-8000-0000000000a9";
export const KEY_B1 = "4e440000-0000-4000-8000-0000000000b1";
/** The id of a key nobody has. */
export const unknownKey = (i: number) => `9e990000-0000-4000-8000-${String(i).padStart(12, "0")}`;

interface Key {
  id: string;
  user_id: string;
  hash: string;
  is_active: boolean;
}
type Session = LiveSessionInsert & { expires_at: string; ended_at: string | null };

/** The database. */
export const db = {
  keys: new Map<string, Key>(),
  sessions: new Map<string, Session>(),
  withPlan: new Set<string>(),
  /** Accounts whose plan is past_due. */
  pastDue: new Set<string>(),
  /** Accounts with an ingest session that is open or ended just now. */
  streaming: new Set<string>(),
  banned: new Set<string>(),
  withoutProfile: new Set<string>(),
  nodes: [] as LiveIngestNodeRow[],
  /** The nodes of an account's open plugin sessions, newest first. */
  pluginNodes: new Map<string, string[]>(),
  /** The queries that fail. */
  failing: new Set<string>(),
  /** The queries that ran, in order. */
  queries: [] as string[],
  /** Runs after a session's key was read, before the session is stored. */
  afterKeyRead: undefined as (() => void) | undefined,
  takenWireIds: 0,
};
export const addKey = (id: string, user_id: string, is_active = true) =>
  db.keys.set(id, { id, user_id, hash: `hash-of-${id}`, is_active });
/** The account's payment failed. */
export const failPayment = (user: string) => {
  db.withPlan.delete(user);
  db.pastDue.add(user);
};
export const queriesOf = (name: string) => db.queries.filter((query) => query === name).length;

/** Everything given to reportError and trackLiveApiError. */
export const reports: { error: unknown; action: string; ids: unknown }[] = [];
export const failures: metrics.LiveApiError[] = [];
spyOn(sentry, "reportError").mockImplementation((error, action, ids) => void reports.push({ error, action, ids }));
spyOn(metrics, "trackLiveApiError").mockImplementation((failure) => void failures.push(failure));

function fake<Module extends object, Name extends keyof Module & string>(
  module: Module,
  name: Name,
  answer: Module[Name] extends (client: never, ...args: infer Args) => Promise<infer Answer>
    ? (...args: Args) => Answer
    : never,
): void {
  spyOn(module as Record<string, (...args: unknown[]) => unknown>, name).mockImplementation(
    async (_client, ...args) => {
      db.queries.push(name);
      if (db.failing.has(name)) throw Object.assign(new Error("connection lost"), { code: "08006" });
      return (answer as (...args: unknown[]) => unknown)(...args);
    },
  );
}

fake(subscriptions, "usersWithActiveSubscription", (ids) => new Set(ids.filter((id) => db.withPlan.has(id))));
fake(subscriptions, "usersWithPlan", (ids) => new Set(ids.filter((id) => db.withPlan.has(id) || db.pastDue.has(id))));
fake(userSessions, "hasIngestSessionSince", (user) => db.streaming.has(user));
fake(liveStatus, "getLiveStreamOfUser", () => null);
fake(bans, "listBannedUserIds", (ids) => new Set(ids.filter((id) => db.banned.has(id))));
fake(users, "hasProfile", (id) => !db.withoutProfile.has(id));
fake(regions, "listLiveIngestNodes", () => regions.liveNodesFromRows(db.nodes));
fake(obsInstances, "listUserInstanceNodes", () => []);
fake(pluginSessions, "listOpenPluginSessionNodeIds", (user) => db.pluginNodes.get(user) ?? []);
fake(accountKeys, "listActiveIngestKeysForUser", (user, keyId) => {
  const keys = [...db.keys.values()]
    .filter((key) => key.user_id === user && key.is_active && (keyId === undefined || key.id === keyId))
    .map(({ id, hash }) => ({
      id,
      label: `Key ${id.slice(-2)}`,
      stream_key_hash: hash,
      stream_key_prefix: `prefix-of-${id}`,
    }));
  db.afterKeyRead?.();
  return keys;
});

const inSeconds = (seconds: number) => new Date(Date.now() + seconds * 1000).toISOString().replace("Z", "+00:00");

// What create_live_session, renew_live_session and the update behind "end" do.
fake(liveSessions, "createLiveSession", (row) => {
  if (db.takenWireIds > 0) {
    db.takenWireIds--;
    return "wire_id_taken";
  }
  const key = db.keys.get(row.key_id);
  if (!key?.is_active || key.user_id !== row.user_id || key.hash !== row.stream_key_hash) return null;
  const open = [...db.sessions.values()].filter((s) => s.key_id === row.key_id && !s.ended_at && Date.parse(s.expires_at) > Date.now());
  if (row.recovering && open.some((s) => s.stream_id !== row.stream_id)) return "live_elsewhere";
  // A revoked session, as far as these routes can tell.
  for (const session of open) session.ended_at = inSeconds(0);
  const expires_at = inSeconds(row.lifetime_s);
  db.sessions.set(row.wire_id, { ...row, expires_at, ended_at: null });
  return { wire_id: row.wire_id, expires_at, latency_ms: row.latency_ms, latency_max_ms: row.latency_max_ms };
});
fake(liveSessions, "renewLiveSessionForUser", (wireId, user, lifetimeS) => {
  const session = db.sessions.get(wireId);
  if (!session || session.user_id !== user || session.ended_at || !db.keys.get(session.key_id)?.is_active) return null;
  if (Date.parse(session.expires_at) <= Date.now()) return null;
  session.expires_at = inSeconds(lifetimeS);
  return { wire_id: wireId, expires_at: session.expires_at };
});
fake(liveSessions, "endLiveSessionForUser", (wireId, user) => {
  const session = db.sessions.get(wireId);
  if (session?.user_id !== user) return null;
  const endedNow = session.ended_at === null;
  session.ended_at ??= inSeconds(0);
  return { endedNow };
});

const { liveSessionRoutes } = await import("@/modules/live-sessions/routes");
const { resetCloudObsLimits } = await import("@/modules/live-sessions/cloud-obs");
const { resetLiveRegionLimits } = await import("@/modules/live-sessions/regions");
const { resetLiveSessionLimits } = await import("@/modules/live-sessions/sessions");

const app = new Hono();
// Stands in for supabaseMiddleware(): the token "user-1" is a session of userId(1).
app.use("/api/*", async (c, next) => {
  const n = /^Bearer user-(\d+)$/.exec(c.req.header("Authorization") ?? "")?.[1];
  const user = n ? { id: userId(Number(n)) } : null;
  c.set("supabase", {
    auth: { getUser: async () => ({ data: { user }, error: user ? null : { status: 401, code: "bad_jwt" } }) },
  } as never);
  await next();
});
app.route("/api/live", liveSessionRoutes);

/** The limits are as at the start of the process. */
export function resetLimits(): void {
  resetLiveSessionLimits();
  resetLiveRegionLimits();
  resetCloudObsLimits();
}

/** For beforeEach: two accounts with a plan and their keys, and no ingest node. */
export function resetLive(): void {
  Object.assign(env, ENV);
  db.keys.clear();
  for (const id of [KEY_A1, KEY_A2]) addKey(id, USER_A);
  addKey(KEY_OFF, USER_A, false);
  addKey(KEY_B1, USER_B);
  db.withPlan = new Set([USER_A, USER_B]);
  for (const collection of [db.sessions, db.pastDue, db.streaming, db.banned, db.withoutProfile, db.pluginNodes, db.failing]) {
    collection.clear();
  }
  db.nodes = [];
  db.queries = [];
  db.afterKeyRead = undefined;
  db.takenWireIds = 0;
  reports.length = 0;
  failures.length = 0;
  resetLimits();
}

interface CallOptions {
  /** null: not signed in. */
  user?: number | null;
  ip?: string;
  userAgent?: string;
  body?: unknown;
}

let calls = 0;
/** One request to /api/live. From user 1 and an address of its own, unless it says otherwise. */
export function call(method: "GET" | "POST", path: string, { user = 1, ip, userAgent, body }: CallOptions = {}) {
  const headers: Record<string, string> = { "CF-Connecting-IP": ip ?? `2001:db8::${(++calls).toString(16)}` };
  if (user !== null) headers.Authorization = `Bearer user-${user}`;
  if (userAgent) headers["User-Agent"] = userAgent;
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return app.request(`/api/live${path}`, { method, headers, body: text });
}

export interface Created {
  session_id: string;
  session_secret: string;
  protocol_version: number;
  stream_key_id: string;
  ingest: { host: string; port: number }[];
  region: string | null;
  expires_at: string;
  expires_in: number;
  latency_ms: number;
  latency_max_ms?: number;
}

export const create = (body: unknown = { stream_key_id: KEY_A1 }, options: CallOptions = {}) =>
  call("POST", "/sessions", { ...options, body });
export async function created(body?: unknown, options?: CallOptions): Promise<Created> {
  const res = await create(body, options);
  if (res.status !== 201) throw new Error(`${res.status} ${await res.text()}`);
  return (await res.json()) as Created;
}
export const renew = (id: string, user?: number | null) => call("POST", `/sessions/${id}/renew`, { user });
export const end = (id: string, user?: number | null) => call("POST", `/sessions/${id}/end`, { user });

/** An answer as status and body, to compare in one go. */
export type Answer = [status: number, body: unknown];
export const answerOf = async (res: Response): Promise<Answer> => [res.status, await res.json()];
