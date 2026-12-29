import { beforeEach, describe, expect, it, mock } from "bun:test";
import type { ButtonTrigger } from "@repo/supabase/queries/workflows/triggers";
import { eventJobId } from "@repo/workflows/queues";
import { type NeutralEvent, NeutralEventSchema } from "@repo/workflows/events/types";
import { Hono } from "hono";

// /api/workflow-buttons through Hono. The user id comes from the token only.

const USER = "0e0e0000-0000-4000-8000-0000000000a1";
const NEIGHBOUR = "0e0e0000-0000-4000-8000-0000000000b2";
const PRESS = "0e0e0000-0000-4000-8000-0000000000c3";

// Spread the real exports: bun shares module mocks across test files.
const realSentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({ ...realSentry, reportError: () => {} }));
const { createWorkflowButtonRoutes } = await import("./buttons");

let app: Hono;
let buttons: Record<string, ButtonTrigger[]>;
let twitch: string | null;
let engineUp: boolean;
let handedIn: { userId: string; event: NeutralEvent }[];

beforeEach(() => {
  buttons = {
    [USER]: [
      { workflowId: "w1", workflowName: "Break", config: { name: "Be right back", look: { icon: "coffee", color: "blue" } } },
      { workflowId: "w2", workflowName: "Hype", config: {} },
    ],
    [NEIGHBOUR]: [{ workflowId: "w3", workflowName: "Theirs", config: {} }],
  };
  twitch = "111";
  engineUp = true;
  handedIn = [];
  app = new Hono();
  // Stands in for supabaseMiddleware(): a token here is the id of its account.
  app.use("*", async (c, next) => {
    const id = c.req.header("Authorization")?.replace("Bearer ", "");
    const user = id ? { id } : null;
    c.set("supabase" as never, { auth: { getUser: async () => ({ data: { user }, error: user ? null : { status: 401, code: "bad_jwt" } }) } } as never);
    await next();
  });
  app.route(
    "/api/workflow-buttons",
    createWorkflowButtonRoutes({
      buttons: async (userId) => buttons[userId] ?? [],
      twitchUserId: async () => twitch,
      handIn: async (userId, event) => {
        if (engineUp) handedIn.push({ userId, event });
        return engineUp;
      },
    }),
  );
});

const as = (token: string | null) => (token ? { Authorization: `Bearer ${token}` } : undefined);
const list = (token: string | null = USER) => app.request("/api/workflow-buttons", { headers: as(token) });
const press = (id: string, body: unknown = { press_id: PRESS }, token: string | null = USER) =>
  app.request(`/api/workflow-buttons/${id}/press`, { method: "POST", headers: as(token), body: JSON.stringify(body) });

describe("the list", () => {
  it("gives the user's own buttons; one without a name has the workflow's", async () => {
    const response = await list();
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual({
      buttons: [
        { id: "w1", name: "Be right back", icon: "coffee", color: "blue" },
        { id: "w2", name: "Hype", icon: "zap", color: "purple" },
      ],
    });
  });

  it("settings it can't read still give a button", async () => {
    buttons[USER] = [{ workflowId: "w1", workflowName: "Break", config: { look: { icon: "gone" } } }];
    expect(await (await list()).json()).toEqual({ buttons: [{ id: "w1", name: "Break", icon: "zap", color: "purple" }] });
  });

  it("needs a sign-in", async () => {
    expect((await list(null)).status).toBe(401);
  });
});

describe("a press", () => {
  it("hands in an event for that one workflow", async () => {
    expect((await press("w1")).status).toBe(202);
    expect(handedIn).toMatchObject([{ userId: USER, event: { type: "button.pressed", broadcasterId: "111", data: { workflowId: "w1", name: "Be right back" } } }]);
    expect(NeutralEventSchema.safeParse(handedIn[0]!.event).success).toBe(true);
  });

  it("sent twice is one job for the engine, a new press is another", async () => {
    await press("w1");
    await press("w1");
    await press("w1", { press_id: "0e0e0000-0000-4000-8000-0000000000d4" });
    const [first, again, next] = handedIn.map(({ event }) => eventJobId(event));
    expect(again).toBe(first!);
    expect(next).not.toBe(first!);
  });

  it("starts nothing for somebody else's button, or one that is off", async () => {
    const response = await press("w3");
    expect([response.status, await response.json()]).toEqual([404, { error: "no_button" }]);
    expect(handedIn).toEqual([]);
  });

  it("says why it can't", async () => {
    expect((await press("w1", { press_id: "x" })).status).toBe(400);
    expect((await press("w1", undefined, null)).status).toBe(401);
    engineUp = false;
    expect((await press("w1")).status).toBe(503);
    twitch = null;
    expect((await press("w1")).status).toBe(409);
  });

  it("is limited per user", async () => {
    for (let i = 0; i < 60; i++) await press("w1");
    const refused = await press("w1");
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect((await press("w3", undefined, NEIGHBOUR)).status).toBe(202);
  });
});
