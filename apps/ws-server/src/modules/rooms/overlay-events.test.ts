import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";

// What each kind of subscriber gets, on a real server.

process.env.NODE_ENV = "development";
process.env.SUPABASE_URL ??= "http://127.0.0.1:54321";
process.env.SUPABASE_SECRET_KEY ??= "test-secret";

const USER = "streamer";
const LINK = "c".repeat(64);
const WIDGET_ID = "aaaaaaaa-0000-0000-0000-000000000001";
const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJnb29kIn0.Z29vZA";

let items: { type: string; widget_id: string | null }[];
let widget: { html: string; js: string; fields: unknown } | null;
let codeLookups: string[][];
const room = () => ({ id: "scene", user_id: USER, subscriber_token: LINK, items });

mock.module("@repo/supabase", () => ({
  supabase: { auth: { getUser: async () => ({ data: { user: { id: USER } } }) } },
}));
mock.module("@repo/supabase/queries/overlays/overlays", () => ({
  getOverlayRoom: async () => ({ data: room() }),
  selectOverlayRooms: async () => ({ data: [room()], error: null }),
}));
mock.module("@repo/supabase/queries/overlays/widgets", () => ({
  selectOverlayWidgetCode: async (_client: unknown, _userId: string, ids: string[]) => {
    codeLookups.push(ids);
    return widget ? { data: [widget], error: null } : { data: null, error: new Error("db down") };
  },
}));

const { fetch: handle, websocket } = await import("@/app");
const { broadcastToRoom, rooms } = await import("./rooms");
const { sweepCredentials } = await import("@/modules/revoke/revoke");

let server: Bun.Server<never>;
const open: WebSocket[] = [];

beforeAll(() => {
  spyOn(console, "log").mockImplementation(() => {});
  spyOn(console, "error").mockImplementation(() => {});
  server = Bun.serve({ port: 0, fetch: handle, websocket } as never);
});
beforeEach(() => {
  widget = { html: "", js: "", fields: {} };
  codeLookups = [];
});
afterEach(async () => {
  for (const ws of open.splice(0)) ws.close();
  while (rooms.has(USER)) await Bun.sleep(2);
});
afterAll(async () => {
  await server.stop(true);
  mock.restore();
});

/** Opens a subscriber. `ask` broadcasts one event of each type and says which of them arrived. */
async function subscribe(token: string) {
  const ws = new WebSocket(`${server.url}ws?role=subscriber&token=${token}`.replace("http", "ws"));
  const got: string[] = [];
  ws.onmessage = ({ data }) => got.push(JSON.parse(String(data)).type);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onclose = reject;
  });
  open.push(ws);
  return async (...types: string[]): Promise<string[]> => {
    got.length = 0;
    for (const type of types) broadcastToRoom(rooms.get(USER)!, type, {});
    // Every subscriber gets this one, after the others.
    broadcastToRoom(rooms.get(USER)!, "workflow.overlay_state", {});
    while (!got.includes("workflow.overlay_state")) await Bun.sleep(2);
    return got.filter((type) => types.includes(type));
  };
}

const EVENTS = ["automod.message.hold", "channel.moderate", "channel.chat.message", "channel.follow"];

describe("the events a subscriber gets", () => {
  test("an overlay link gets what its widgets use; the signed-in streamer gets everything", async () => {
    items = [{ type: "chat_widget", widget_id: null }];
    const overlay = await subscribe(LINK);
    const streamer = await subscribe(JWT);
    expect(await overlay(...EVENTS)).toEqual(["channel.chat.message"]);
    expect(await streamer(...EVENTS)).toEqual(EVENTS);
    expect(codeLookups).toEqual([]);
  });

  test("a custom widget gets a moderation event only when its code names it", async () => {
    items = [{ type: "custom_widget", widget_id: WIDGET_ID }];
    const overlay = await subscribe(LINK);
    expect(await overlay(...EVENTS)).toEqual(["channel.chat.message", "channel.follow"]);
    open.at(-1)!.close();

    widget = { html: "", js: "if (listener === 'channel.moderate') log(event);", fields: {} };
    const modLog = await subscribe(LINK);
    expect(await modLog(...EVENTS)).toEqual(["channel.moderate", "channel.chat.message", "channel.follow"]);
    expect(codeLookups).toEqual([[WIDGET_ID], [WIDGET_ID]]);
  });

  test("a widget's code that can't be read is tried again a minute later, and then once is enough", async () => {
    items = [{ type: "custom_widget", widget_id: WIDGET_ID }];
    widget = null;
    const overlay = await subscribe(LINK);
    expect(await overlay(...EVENTS)).toEqual(["channel.chat.message", "channel.follow"]);

    widget = { html: "", js: "'channel.moderate'", fields: {} };
    await sweepCredentials();
    await sweepCredentials();
    expect(await overlay(...EVENTS)).toEqual(["channel.moderate", "channel.chat.message", "channel.follow"]);
    expect(codeLookups).toHaveLength(2);
  });
});
