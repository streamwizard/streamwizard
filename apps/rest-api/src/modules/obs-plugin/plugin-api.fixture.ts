import { spyOn, mock } from "bun:test";
import { createHash, randomBytes } from "crypto";
import { Hono } from "hono";
import type { AccountOutputKey } from "@repo/supabase/queries/ingest/account-keys";
import type { LiveIngestNodeRow } from "@repo/supabase/queries/ingest/regions";
import type { PluginSessionInsert } from "@repo/supabase/queries/obs-plugin/plugin-sessions";

/**
 * /api/obs-plugin with the database's part in memory, for the tests in this
 * folder. The token, access, node and crypto code is the real one. What the SQL
 * functions do is tested in supabase/tests/database.
 */

process.env.TOKEN_ENCRYPTION_KEY ??= randomBytes(32).toString("hex");

export const PLUGIN_ENDPOINTS = [{ host: "192.0.2.20", port: 7001 }];
export const USER_A = "0e0e0000-0000-4000-8000-0000000000a1";
export const USER_B = "0e0e0000-0000-4000-8000-0000000000b1";
/** Two of user A, one of user B. */
export const INSTANCE_A = "1a570000-0000-4000-8000-0000000000a1";
export const INSTANCE_A2 = "1a570000-0000-4000-8000-0000000000a2";
export const INSTANCE_B = "1a570000-0000-4000-8000-0000000000b1";

interface InstanceRow {
  id: string;
  user_id: string;
  name: string;
  token_hash: string;
  revoked_at: string | null;
}
interface SessionRow extends Omit<PluginSessionInsert, "token_hash" | "lifetime_s"> {
  user_id: string;
  expires_at: string;
  ended_at: string | null;
  revoked_at: string | null;
}
interface KeyRow extends AccountOutputKey {
  user_id: string;
}

export const env = { LIVE_PLUGIN_INGEST_ENDPOINTS: PLUGIN_ENDPOINTS } as {
  LIVE_PLUGIN_INGEST_ENDPOINTS: { host: string; port: number }[];
  LIVE_PLUGIN_LATENCY_MS: number;
  LIVE_PLUGIN_SESSION_LIFETIME_S: number;
  LIVE_PLUGIN_MIN_VERSION: string | undefined;
};

export type FailingRead =
  | "token"
  | "tokens"
  | "plan"
  | "ban"
  | "profile"
  | "nodes"
  | "phone"
  | "name"
  | "feeds"
  | "session";
export type FailingWrite = "create" | "renew" | "end";

function emptyDatabase() {
  return {
    instances: new Map<string, InstanceRow>(),
    sessions: new Map<string, SessionRow>(),
    names: new Map<string, string | null>(),
    planHolders: new Set<string>(),
    /** Accounts whose plan is past_due. */
    pastDue: new Set<string>(),
    /** Accounts with an ingest session that is open or ended just now. */
    streaming: new Set<string>(),
    banned: new Set<string>(),
    /** Active output keys only, oldest first. */
    outputKeys: [] as KeyRow[],
    nodes: [] as LiveIngestNodeRow[],
    /** The nodes of an account's open phone sessions, newest first. */
    phoneNodeIds: new Map<string, string[]>(),
    /** What fails, as when the database can't be reached. */
    failing: new Set<FailingRead | FailingWrite>(),
    /** How many of the next wire ids are taken. */
    takenWireIds: 0,
    /** Runs between the token check and the insert. */
    beforeInsert: () => {},
    /** Replaces the reload of all live tokens. */
    listTokens: null as ((signal: AbortSignal) => Promise<never>) | null,
    reads: { token: 0, tokens: 0 },
    inserts: 0,
  };
}
export let db = emptyDatabase();

function mayFail(what: FailingRead | FailingWrite): void {
  if (db.failing.has(what)) throw new Error(`${what}: connection refused`);
}
const now = () => new Date().toISOString();
/** A timestamp as PostgREST sends it. */
const inSeconds = (seconds: number) => new Date(Date.now() + seconds * 1000).toISOString().replace("Z", "+00:00");
const isOpen = (s: SessionRow) => !s.ended_at && !s.revoked_at;
const revokeSessions = (instanceId: string) => {
  for (const s of db.sessions.values()) if (s.instance_id === instanceId && isOpen(s)) s.revoked_at = now();
};

/** Revokes an instance's token and its open sessions, as revoke_obs_plugin_instance does. */
export function revokeInstance(id: string): void {
  db.instances.get(id)!.revoked_at = now();
  revokeSessions(id);
}

mock.module("@repo/supabase", () => ({ supabase: {} }));
mock.module("@/env", () => ({ env }));

const realSubscriptions = await import("@repo/supabase/queries/subscriptions/subscriptions");
mock.module("@repo/supabase/queries/subscriptions/subscriptions", () => ({
  ...realSubscriptions,
  usersWithActiveSubscription: async (_c: unknown, ids: string[], product: string) => {
    mayFail("plan");
    return new Set(product === "cloud_obs" ? ids.filter((id) => db.planHolders.has(id)) : []);
  },
  usersWithPlan: async (_c: unknown, ids: string[], product: string) => {
    mayFail("plan");
    return new Set(product === "cloud_obs" ? ids.filter((id) => db.planHolders.has(id) || db.pastDue.has(id)) : []);
  },
}));
const realUserSessions = await import("@repo/supabase/queries/ingest/user-sessions");
mock.module("@repo/supabase/queries/ingest/user-sessions", () => ({
  ...realUserSessions,
  hasIngestSessionSince: async (_c: unknown, userId: string) => db.streaming.has(userId),
}));
const realLiveStatus = await import("@repo/supabase/queries/stream/live-status");
mock.module("@repo/supabase/queries/stream/live-status", () => ({ ...realLiveStatus, getLiveStreamOfUser: async () => null }));
const realBanned = await import("@repo/supabase/queries/users/banned-accounts");
mock.module("@repo/supabase/queries/users/banned-accounts", () => ({
  ...realBanned,
  listBannedUserIds: async (_c: unknown, ids: string[]) => {
    mayFail("ban");
    return new Set(ids.filter((id) => db.banned.has(id)));
  },
}));
const realUsers = await import("@repo/supabase/queries/users/user");
mock.module("@repo/supabase/queries/users/user", () => ({
  ...realUsers,
  hasProfile: async (_c: unknown, id: string) => {
    mayFail("profile");
    return db.names.has(id);
  },
  getUserNames: async (_c: unknown, ids: string[]) => {
    mayFail("name");
    return new Map(ids.filter((id) => db.names.has(id)).map((id) => [id, db.names.get(id)!]));
  },
}));
const realKeys = await import("@repo/supabase/queries/ingest/account-keys");
mock.module("@repo/supabase/queries/ingest/account-keys", () => ({
  ...realKeys,
  getActiveOutputKeysForUser: async (_c: unknown, userId: string) => {
    mayFail("feeds");
    return db.outputKeys.filter((key) => key.user_id === userId);
  },
}));
const realLive = await import("@repo/supabase/queries/ingest/live-sessions");
mock.module("@repo/supabase/queries/ingest/live-sessions", () => ({
  ...realLive,
  listOpenLiveSessionNodeIds: async (_c: unknown, userId: string) => {
    mayFail("phone");
    return db.phoneNodeIds.get(userId) ?? [];
  },
}));
const realRegions = await import("@repo/supabase/queries/ingest/regions");
mock.module("@repo/supabase/queries/ingest/regions", () => ({
  ...realRegions,
  // The real filter and order over the rows.
  listLiveIngestNodes: async () => {
    mayFail("nodes");
    return realRegions.liveNodesFromRows(db.nodes);
  },
}));
const realPlugin = await import("@repo/supabase/queries/obs-plugin/plugin-sessions");
mock.module("@repo/supabase/queries/obs-plugin/plugin-sessions", () => ({
  ...realPlugin,
  getPluginInstanceByTokenHash: async (_c: unknown, tokenHash: string) => {
    db.reads.token++;
    mayFail("token");
    return [...db.instances.values()].find((row) => row.token_hash === tokenHash) ?? null;
  },
  listActivePluginTokenHashes: async (_c: unknown, signal: AbortSignal) => {
    db.reads.tokens++;
    mayFail("tokens");
    return db.listTokens?.(signal) ?? [...db.instances.values()].filter((row) => !row.revoked_at);
  },
  createPluginSession: async (_c: unknown, { token_hash, lifetime_s, ...row }: PluginSessionInsert) => {
    db.inserts++;
    db.beforeInsert();
    mayFail("create");
    if (db.takenWireIds > 0) {
      db.takenWireIds--;
      return "wire_id_taken";
    }
    const instance = db.instances.get(row.instance_id);
    if (!instance || instance.token_hash !== token_hash || instance.revoked_at) return null;
    revokeSessions(instance.id);
    const expires_at = inSeconds(lifetime_s);
    db.sessions.set(row.wire_id, { ...row, user_id: instance.user_id, expires_at, ended_at: null, revoked_at: null });
    return { wire_id: row.wire_id, expires_at };
  },
  renewPluginSessionForInstance: async (_c: unknown, wireId: string, instanceId: string, lifetimeS: number) => {
    mayFail("renew");
    const session = db.sessions.get(wireId);
    if (session?.instance_id !== instanceId || !isOpen(session) || Date.parse(session.expires_at) <= Date.now())
      return null;
    session.expires_at = inSeconds(lifetimeS);
    return { wire_id: wireId, expires_at: session.expires_at };
  },
  endPluginSessionForInstance: async (_c: unknown, wireId: string, instanceId: string) => {
    mayFail("end");
    const session = db.sessions.get(wireId);
    if (session?.instance_id !== instanceId) return null;
    const endedNow = !session.ended_at;
    session.ended_at ??= now();
    return { endedNow };
  },
  getPluginSessionByWireId: async (_c: unknown, wireId: string) => {
    mayFail("session");
    return db.sessions.get(wireId) ?? null;
  },
}));

/** Everything that was reported. A throttled report is here every time. */
export let reports: { context: string; message: string; extra: unknown }[] = [];
const record = (error: unknown, context: string, extra?: unknown) => {
  reports.push({ context, message: String(error instanceof Error ? error.message : error), extra });
};
spyOn(await import("@repo/sentry"), "reportError").mockImplementation(record);
spyOn(await import("@/lib/report-throttled"), "reportThrottled").mockImplementation(record);

const { resetPluginAuthorization } = await import("./authorize");
const { resetPluginSessionCounts } = await import("./sessions");
const { hashPluginToken, newPluginToken } = await import("./token");
const { obsPluginRoutes } = await import("./routes");

const app = new Hono();
app.route("/api/obs-plugin", obsPluginRoutes);

/** Each instance's plugin token. */
let tokens = new Map<string, string>();
export const tokenOf = (instanceId: string) => tokens.get(instanceId)!;
export const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

export function addInstance(id: string, userId: string, name: string): void {
  const token = newPluginToken();
  tokens.set(id, token);
  db.instances.set(id, { id, user_id: userId, name, token_hash: hashPluginToken(token), revoked_at: null });
}

/** Two accounts with a plan, and three instances with a token. Call it before each test. */
export function resetPluginApi(): void {
  db = emptyDatabase();
  tokens = new Map();
  reports = [];
  Object.assign(env, {
    LIVE_PLUGIN_INGEST_ENDPOINTS: PLUGIN_ENDPOINTS,
    LIVE_PLUGIN_LATENCY_MS: 300,
    LIVE_PLUGIN_SESSION_LIFETIME_S: 86_400,
    LIVE_PLUGIN_MIN_VERSION: undefined,
  });
  db.names.set(USER_A, "streamer_a").set(USER_B, "streamer_b");
  db.planHolders.add(USER_A).add(USER_B);
  addInstance(INSTANCE_A, USER_A, "Studio PC");
  addInstance(INSTANCE_A2, USER_A, "Laptop");
  addInstance(INSTANCE_B, USER_B, "PC of B");
  resetPluginAuthorization();
  resetPluginSessionCounts();
}

/** The account's payment failed. */
export function failPayment(userId: string): void {
  db.planHolders.delete(userId);
  db.pastDue.add(userId);
}

/** The three ways an account loses its access. */
export const LOST_ACCESS: [string, () => void][] = [
  ["its plan ended", () => void db.planHolders.delete(USER_A)],
  ["it is banned", () => void db.banned.add(USER_A)],
  ["its data is being deleted", () => void db.names.delete(USER_A)],
];

let calls = 0;
interface CallOptions {
  /** The whole Authorization header, or null for none. */
  auth?: string | null;
  /** Another address for every call unless one is given, so the limit per address stays out of the way. */
  ip?: string;
  userAgent?: string;
}
export function call(
  method: "GET" | "POST",
  path: string,
  { auth, ip, userAgent }: CallOptions = {},
): Promise<Response> {
  const headers = new Headers({ "cf-connecting-ip": ip ?? `198.51.100.${(calls++ % 250) + 1}` });
  if (auth) headers.set("Authorization", auth);
  if (userAgent !== undefined) headers.set("User-Agent", userAgent);
  return Promise.resolve(app.request(`/api/obs-plugin${path}`, { method, headers }));
}

const bearer = (instanceId: string) => `Bearer ${tokenOf(instanceId)}`;
export const create = (instanceId = INSTANCE_A, options: CallOptions = {}) =>
  call("POST", "/sessions", { auth: bearer(instanceId), ...options });
export const renew = (sessionId: string, instanceId = INSTANCE_A, ip?: string) =>
  call("POST", `/sessions/${sessionId}/renew`, { auth: bearer(instanceId), ip });
export const end = (sessionId: string, instanceId = INSTANCE_A, ip?: string) =>
  call("POST", `/sessions/${sessionId}/end`, { auth: bearer(instanceId), ip });
export const feeds = (instanceId = INSTANCE_A, ip?: string) => call("GET", "/feeds", { auth: bearer(instanceId), ip });
/** A well-formed token that no instance has. */
export const unknownToken = () => `Bearer ${newPluginToken()}`;

export interface CreatedSession {
  session_id: string;
  session_secret: string;
  protocol_version: number;
  ingest: { host: string; port: number }[];
  expires_at: string;
  expires_in: number;
  latency_ms: number;
  instance: { id: string; name: string };
  account: { display_name: string };
}
/** Opens a session, which has to work. */
export async function open(instanceId = INSTANCE_A): Promise<CreatedSession> {
  const res = await create(instanceId);
  if (res.status !== 201) throw new Error(`Opening a session gave ${res.status}`);
  return (await res.json()) as CreatedSession;
}

export async function answer(call: Promise<Response>): Promise<{ status: number; body: unknown }> {
  const res = await call;
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}
export const INVALID_TOKEN = { status: 401, body: { error: "Invalid plugin token" } };
export const NO_ACCESS = { status: 403, body: { error: "This account has no access to StreamWizard Live" } };
export const NOT_FOUND = { status: 404, body: { error: "Session not found" } };
