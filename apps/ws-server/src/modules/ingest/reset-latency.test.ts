import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import type { ServerWebSocket } from "bun";
import { calculateJwkThumbprint, exportJWK, generateKeyPair } from "jose";
import {
  resetSigningKey,
  SERVICE_NAMES,
  SERVICE_POLICY,
  signServiceToken,
  type ServiceName,
  type ServiceScope,
} from "@repo/service-token";
import type { ConnectionData } from "@/types/connections";

// The delay reset of a running session, from rest-api's call to the frame on
// the node's socket, with real service tokens.

process.env.NODE_ENV = "development";
process.env.SUPABASE_URL ??= "http://127.0.0.1:54321";
process.env.SUPABASE_SECRET_KEY ??= "test-secret";

const signing = new Map<ServiceName, string>();
const keys: object[] = [];
for (const svc of SERVICE_NAMES) {
  const { privateKey, publicKey } = await generateKeyPair("EdDSA", { crv: "Ed25519", extractable: true });
  const pub = await exportJWK(publicKey);
  const kid = await calculateJwkThumbprint(pub);
  signing.set(svc, JSON.stringify({ ...(await exportJWK(privateKey)), kid, alg: "EdDSA", svc }));
  keys.push({ ...pub, kid, alg: "EdDSA", svc });
}
process.env.WS_SERVICE_JWKS = JSON.stringify({ keys });

const ingestQueries = await import("@repo/supabase/queries/ingest/ingest");
const { ingestRoutes } = await import("./routes");
const { ingestSessions } = await import("./sessions");
const { websocketHandlers } = await import("@/modules/connections/socket");

const USER = "11111111-0000-4000-8000-000000000001";
const NODE = "aaaaaaaa-0000-4000-8000-0000000000a1";
const OTHER_NODE = "aaaaaaaa-0000-4000-8000-0000000000a2";

let next = 0;
const newId = () => `5e550000-0000-4000-8000-${String(++next).padStart(12, "0")}`;

/** A running session of NODE. */
function running(sessionId = newId()): string {
  ingestSessions.register({ sessionId, userId: USER, nodeId: NODE, streamKeyId: USER, label: null });
  return sessionId;
}

const opened: ServerWebSocket<ConnectionData>[] = [];
/** Opens a node's socket the way the server does. `answer` is what Bun's send() gives. */
function openNode(ingestNodeId: string, answer = 1) {
  const got: unknown[] = [];
  const ws = {
    data: { role: "ingest-node", userId: "_bot", ingestNodeId, channels: new Set(), connectedAt: Date.now(), connId: `reset-${++next}` },
    send: (frame: string) => {
      got.push(JSON.parse(frame));
      return answer;
    },
  } as unknown as ServerWebSocket<ConnectionData>;
  websocketHandlers.open(ws);
  opened.push(ws);
  return { got, close: () => websocketHandlers.close(ws) };
}

/** What a token has to name, for the scopes that are for one node, server or person. */
const NAMED: Partial<Record<ServiceScope, Record<string, string>>> = {
  "ingest-node": { node: NODE },
  "discord-servers": { guild: "1001" },
  "discord-viewers": { viewer: "2001" },
};

async function bearer(svc: ServiceName, scope: ServiceScope): Promise<string> {
  process.env.WS_SERVICE_SIGNING_JWK = signing.get(svc)!;
  resetSigningKey();
  return `Bearer ${await signServiceToken(scope, NAMED[scope])}`;
}

async function reset(sessionId: string, authorization?: string, method = "POST"): Promise<Response> {
  const path = `/internal/ingest-sessions/${sessionId}/reset-latency`;
  const headers = { authorization: authorization ?? (await bearer("rest-api", "ingest-sessions")) };
  return ingestRoutes(new Request(`http://ws.test${path}`, { method, headers }), path)!;
}

let lookup: ReturnType<typeof spyOn<typeof ingestQueries, "getIngestSessionRoute">>;
beforeEach(() => {
  lookup = spyOn(ingestQueries, "getIngestSessionRoute").mockResolvedValue(null);
});
afterEach(() => {
  for (const ws of opened.splice(0)) websocketHandlers.close(ws);
  lookup.mockRestore();
});

describe("POST /internal/ingest-sessions/:id/reset-latency", () => {
  test("the session's node gets the frame it knows, and no other node does", async () => {
    const [node, other] = [openNode(NODE), openNode(OTHER_NODE)];
    const session = running();

    const res = await reset(session);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(node.got).toEqual([{ kind: "reset_latency", session_id: session }]);
    expect(other.got).toEqual([]);
  });

  test("a node that is dialling again gets it on both sockets", async () => {
    const [old, fresh] = [openNode(NODE), openNode(NODE)];
    expect((await reset(running())).status).toBe(200);
    expect([old.got.length, fresh.got.length]).toEqual([1, 1]);
  });

  test("a frame that waits its turn counts as sent, a dropped one doesn't", async () => {
    const waiting = openNode(NODE, -1);
    expect((await reset(running())).status).toBe(200);
    waiting.close();
    openNode(NODE, 0);
    expect((await reset(running())).status).toBe(503);
  });

  test("503 while the node isn't connected, also after its socket closed", async () => {
    openNode(OTHER_NODE);
    const session = running();
    expect((await reset(session)).status).toBe(503);

    const node = openNode(NODE);
    node.close();
    expect((await reset(session)).status).toBe(503);
    expect(node.got).toEqual([]);
  });

  test("404 for a session that is unknown, has ended or has no node; 400 for an id that isn't one", async () => {
    const node = openNode(NODE);
    expect((await reset(newId())).status).toBe(404);

    const ended = running();
    ingestSessions.end(ended);
    expect((await reset(ended)).status).toBe(404);

    lookup.mockResolvedValue({ user_id: USER, node_id: null, key_id: USER, label: null, ended_at: null });
    expect((await reset(newId())).status).toBe(404);

    expect((await reset("not-a-uuid")).status).toBe(400);
    expect(node.got).toEqual([]);
  });

  test("after a restart every running session is found again, however many ask at once", async () => {
    const node = openNode(NODE);
    lookup.mockResolvedValue({ user_id: USER, node_id: NODE, key_id: USER, label: null, ended_at: null });
    // More than one requester may look up in ten seconds (sessions.ts).
    const answers = await Promise.all(Array.from({ length: 30 }, () => reset(newId())));
    expect(answers.map((res) => res.status)).toEqual(answers.map(() => 200));
    expect(node.got).toHaveLength(30);
  });

  test("only rest-api, with a token for ingest sessions, may ask for it", async () => {
    const node = openNode(NODE);
    const session = running();
    const refused: string[] = [];
    for (const svc of SERVICE_NAMES) {
      const scopes: readonly ServiceScope[] = [...SERVICE_POLICY[svc], "ingest-sessions"];
      for (const scope of new Set(scopes)) {
        const res = await reset(session, await bearer(svc, scope));
        if (svc === "rest-api" && scope === "ingest-sessions") expect(res.status).toBe(200);
        else refused.push(`${svc} ${scope} ${res.status}`);
      }
    }
    expect(refused.length).toBeGreaterThan(SERVICE_NAMES.length);
    expect(refused.filter((line) => !line.endsWith(" 401"))).toEqual([]);
    expect((await reset(session, "")).status).toBe(401);
    expect(node.got).toHaveLength(1);
  });

  test("anything but a POST is refused", async () => {
    expect((await reset(running(), undefined, "GET")).status).toBe(405);
  });
});
