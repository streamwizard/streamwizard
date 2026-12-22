import { beforeEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { createAgentKey } from "@repo/cms/agent/key";
import { AttemptLimiter } from "@/lib/attempt-limiter";
import { AGENT_KEY_REFUSED, agentKeyAuth, type StoredAgentKey } from "@/middleware/agent-key-auth";

const { key, publicId, hash } = createAgentKey();
let stored: StoredAgentKey;
let used: string[];
let asked: string[];
let now: number;
let app: Hono;

beforeEach(() => {
  stored = { id: "key-1", userId: "admin-1", name: "Claude", hash, works: true };
  used = [];
  asked = [];
  now = 0;
  app = new Hono();
  app.use(
    "*",
    agentKeyAuth({
      find: async (id) => {
        asked.push(id);
        return id === publicId ? stored : null;
      },
      onUsed: (id) => void used.push(id),
      limiter: new AttemptLimiter({ windowMs: 60_000, now: () => now }),
      limit: 3,
    }),
  );
  app.get("/", (c) => c.json(c.get("agentKey")));
});

const get = (authorization?: string) => app.request("/", { headers: authorization ? { authorization } : {} });

describe("agentKeyAuth", () => {
  test("lets a working key in, and says whose it is", async () => {
    const response = await get(`Bearer ${key}`);
    expect(await response.json()).toEqual({ id: "key-1", userId: "admin-1", name: "Claude" });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(used).toEqual(["key-1"]);
  });

  test("gives every key that doesn't work the same answer", async () => {
    const answers: { status: number; body: unknown; headers: unknown }[] = [];
    const refuse = async (authorization?: string) => {
      const response = await get(authorization);
      answers.push({ status: response.status, body: await response.json(), headers: [...response.headers] });
    };
    await refuse();
    await refuse(key);
    await refuse("Bearer something-else");
    // One nobody made, and the right id with another secret.
    await refuse(`Bearer ${createAgentKey().key}`);
    await refuse(`Bearer ${key.slice(0, 19)}${"x".repeat(43)}`);
    // Turned off, past its end, or its owner is no admin any more: the database says so.
    stored = { ...stored, works: false };
    await refuse(`Bearer ${key}`);
    expect(answers).toHaveLength(6);
    for (const answer of answers) expect(answer).toEqual(answers[0]!);
    expect(answers[0]).toMatchObject({ status: 401, body: AGENT_KEY_REFUSED });
    expect(used).toEqual([]);
  });

  test("asks again for every request, so a key that is turned off stops right away", async () => {
    expect((await get(`Bearer ${key}`)).status).toBe(200);
    stored = { ...stored, works: false };
    expect((await get(`Bearer ${key}`)).status).toBe(401);
    expect(asked).toEqual([publicId, publicId]);
  });

  test("limits the requests of one key", async () => {
    for (let i = 0; i < 3; i++) expect((await get(`Bearer ${key}`)).status).toBe(200);
    now = 20_000;
    const response = await get(`Bearer ${key}`);
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("40");
    now = 60_000;
    expect((await get(`Bearer ${key}`)).status).toBe(200);
  });

  test("an unanswered lookup lets nobody in", async () => {
    const failing = new Hono();
    failing.onError((_, c) => c.json({}, 500));
    const find = async () => {
      throw new Error("no answer");
    };
    failing.use("*", agentKeyAuth({ find, onUsed: () => {}, limiter: new AttemptLimiter({ windowMs: 1 }), limit: 3 }));
    failing.get("/", (c) => c.text("in"));
    expect((await failing.request("/", { headers: { authorization: `Bearer ${key}` } })).status).toBe(500);
  });
});
