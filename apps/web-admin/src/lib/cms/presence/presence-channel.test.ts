import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { RealtimeClient } from "@supabase/supabase-js";
import { TYPING_MS, type OthersHere } from "./others-here";
import { LEAVE_MS, LOST_MS, openPresence, RETRY_MS, STUCK_MS, type Presence, type PresenceOptions } from "./presence-channel";

// The channel against a stand-in for Realtime. The real one is in
// e2e/others-here.e2e.ts, and who may join is in cms_post_presence.test.sql.

const POST = "bbbbbbbb-0000-4000-8000-000000000001";
const ME = "aaaaaaaa-0000-4000-8000-000000000001";
const ALEX = "aaaaaaaa-0000-4000-8000-000000000002";
type State = "SUBSCRIBED" | "CLOSED" | "CHANNEL_ERROR";

class FakeChannel {
  topic: string;
  sent: unknown[] = [];
  removed = false;
  state: Record<string, unknown[]> = {};
  #refs = 0;
  #on: Record<string, (event?: unknown) => void> = {};
  #status: (state: State) => void = () => {};

  constructor(
    topic: string,
    readonly options: unknown,
  ) {
    this.topic = `realtime:${topic}`;
  }
  on(_type: string, { event }: { event: string }, handle: (event?: unknown) => void) {
    this.#on[event] = handle;
    return this;
  }
  subscribe(status: (state: State) => void) {
    this.#status = status;
    return this;
  }
  presenceState = () => this.state;
  track = async (payload: unknown) => {
    this.sent.push(payload);
    return "ok";
  };
  is(state: State) {
    this.#status(state);
  }
  /** Everyone who was here goes, and these are here now. */
  here(state: Record<string, object[]>) {
    for (const [key, leftPresences] of Object.entries(this.state)) {
      this.#on.leave!({ key, currentPresences: [], leftPresences });
    }
    this.state = Object.fromEntries(
      Object.entries(state).map(([key, tabs]) => [key, tabs.map((tab) => ({ ...tab, presence_ref: `${this.#refs++}` }))]),
    );
    this.#on.sync!();
  }
}

let channels: FakeChannel[];
let session: { user: { id: string } } | null;
let connected: boolean;
let tokens: number;
let shown: OthersHere[];
let refused: number;
let open: Presence[];

const client = {
  auth: { getSession: async () => ({ data: { session } }) },
  realtime: {
    setAuth: async () => void tokens++,
    isConnected: () => connected,
  },
  getChannels: () => channels.filter((channel) => !channel.removed),
  channel: (topic: string, options: unknown) => {
    const channel = new FakeChannel(topic, options);
    channels.push(channel);
    return channel;
  },
  removeChannel: async (channel: FakeChannel) => {
    channel.removed = true;
    channel.is("CLOSED");
  },
};

const settle = async () => {
  for (let turn = 0; turn < 20; turn++) await Promise.resolve();
};
const pass = async (ms: number) => {
  jest.advanceTimersByTime(ms);
  await settle();
};
const last = () => channels.at(-1)!;
const now = () => shown.at(-1);
async function start(options: PresenceOptions = {}) {
  const presence = openPresence(POST, (here) => shown.push(here), {
    loadClient: async () => client as never,
    onRefused: () => void refused++,
    ...options,
  });
  open.push(presence);
  await settle();
  return presence;
}
async function join() {
  const presence = await start();
  last().is("SUBSCRIBED");
  return presence;
}

beforeEach(() => {
  jest.useFakeTimers();
  channels = [];
  session = { user: { id: ME } };
  connected = true;
  tokens = 0;
  shown = [];
  refused = 0;
  open = [];
});
afterEach(() => {
  for (const presence of open) presence.close();
  jest.useRealTimers();
});

test("joins the post's private channel as this account, and says only whether someone types", async () => {
  await join();
  expect(last().topic).toBe(`realtime:cms-post:${POST}`);
  expect(last().options).toEqual({ config: { private: true, presence: { key: ME } } });
  expect(last().sent).toEqual([{ editing: false }]);
});

test("typing sends one message when it starts and one when it has stopped for a minute", async () => {
  const presence = await join();
  for (let key = 0; key < 200; key++) {
    presence.typed();
    await pass(1_000);
  }
  expect(last().sent).toEqual([{ editing: false }, { editing: true }]);
  await pass(TYPING_MS - 1_001);
  expect(last().sent).toHaveLength(2);
  await pass(2);
  expect(last().sent).toEqual([{ editing: false }, { editing: true }, { editing: false }]);
  await pass(TYPING_MS * 10);
  expect(last().sent).toHaveLength(3);
});

test("what was typed before the channel was there is said once it is", async () => {
  const presence = await start();
  presence.typed();
  expect(last().sent).toEqual([]);
  last().is("SUBSCRIBED");
  expect(last().sent).toEqual([{ editing: true }]);
});

test("someone who reloads doesn't leave, someone who stays away does", async () => {
  await join();
  last().here({ [ME]: [{ editing: false }], [ALEX]: [{ editing: true }] });
  expect(now()).toEqual({ people: [{ id: ALEX, editing: true }], known: true });

  last().here({ [ME]: [{ editing: false }] });
  await pass(LEAVE_MS - 1);
  last().here({ [ME]: [{ editing: false }], [ALEX]: [{ editing: true }] });
  await pass(LEAVE_MS);
  expect(shown).toHaveLength(1);

  last().here({ [ME]: [{ editing: false }] });
  await pass(LEAVE_MS);
  expect(now()).toEqual({ people: [], known: true });
});

test("a connection that is back in time changes nothing, and says again what is going on here", async () => {
  await join();
  last().here({ [ALEX]: [{ editing: false }] });
  last().is("CHANNEL_ERROR");
  await pass(LOST_MS - 1);
  last().is("SUBSCRIBED");
  last().here({ [ALEX]: [{ editing: false }] });
  await pass(LOST_MS);
  expect(shown).toHaveLength(1);
  expect(last().sent).toEqual([{ editing: false }, { editing: false }]);
  expect(channels).toHaveLength(1);
});

test("without a connection it says that it doesn't know, and starts over when it is back", async () => {
  await join();
  last().here({ [ALEX]: [{ editing: true }] });
  last().is("CHANNEL_ERROR");
  await pass(LOST_MS);
  expect(now()).toEqual({ people: [{ id: ALEX, editing: true }], known: false });

  last().is("SUBSCRIBED");
  last().here({});
  expect(now()).toEqual({ people: [], known: true });
});

test("a channel the server ends is opened again, soon the first time and slowly after that", async () => {
  await join();
  last().is("CLOSED");
  await pass(2_000);
  expect(channels).toHaveLength(2);
  last().is("SUBSCRIBED");
  last().is("CLOSED");
  await pass(RETRY_MS - 1);
  expect(channels).toHaveLength(2);
  await pass(1);
  expect(channels).toHaveLength(3);
});

test("not let in for a minute: reported once, and tried now and then", async () => {
  await start();
  for (let attempt = 1; attempt <= 3; attempt++) {
    last().is("CHANNEL_ERROR");
    await pass(STUCK_MS);
    expect(last().removed).toBe(true);
    await pass(RETRY_MS);
    expect(channels).toHaveLength(attempt + 1);
  }
  expect(refused).toBe(1);
  expect(shown).toEqual([]);
});

test("offline is nothing to report", async () => {
  connected = false;
  await start();
  last().is("CHANNEL_ERROR");
  await pass(STUCK_MS);
  expect(refused).toBe(0);
});

test("signed out, or without the code for it, nothing breaks and it tries again", async () => {
  session = null;
  await start();
  expect(channels).toEqual([]);
  session = { user: { id: ME } };
  await pass(2_000);
  expect(channels).toHaveLength(1);

  let loads = 0;
  const presence = await start({
    loadClient: async () => {
      loads++;
      throw new Error("offline");
    },
  });
  presence.typed();
  await pass(2_000);
  expect(loads).toBe(2);
  expect(shown).toEqual([]);
});

test("a session the server renewed gets to the channel before the old one ends", async () => {
  await join();
  const before = tokens;
  await pass(60_000);
  expect(tokens).toBe(before + 1);
});

test("mounted twice right after each other there is one channel, and closing leaves it", async () => {
  const first = openPresence(POST, (here) => shown.push(here), { loadClient: async () => client as never });
  first.close();
  const second = await start();
  expect(channels).toHaveLength(1);

  // Also when the first one got as far as joining.
  second.close();
  expect(last().removed).toBe(true);
  last().removed = false;
  await start();
  expect(channels.map(({ removed }) => removed)).toEqual([true, false]);

  open.at(-1)!.close();
  last().here({ [ALEX]: [{ editing: true }] });
  await pass(RETRY_MS * 2);
  expect(client.getChannels()).toEqual([]);
  expect(shown).toEqual([]);
});

/** Realtime's server, as far as one channel needs it, for the real realtime-js. */
class FakeSocket {
  static last: FakeSocket;
  readyState = 0;
  onopen = () => {};
  onmessage: (message: { data: string }) => void = () => {};
  onclose: (event: unknown) => void = () => {};
  #topic = "";
  #joinRef = "";
  /** Who is there when a page joins. */
  static there: object = {};

  constructor() {
    FakeSocket.last = this;
    setTimeout(() => {
      this.readyState = 1;
      this.onopen();
    }, 0);
  }
  send(message: string) {
    const [joinRef, ref, topic, event] = JSON.parse(message);
    if (event !== "phx_join") return;
    this.#topic = topic;
    this.#joinRef = joinRef;
    this.#say(ref, "phx_reply", { status: "ok", response: { postgres_changes: [] } });
    this.#say(null, "presence_state", FakeSocket.there);
  }
  diff(joins: object, leaves: object) {
    this.#say(null, "presence_diff", { joins, leaves });
  }
  #say(ref: string | null, event: string, payload: object) {
    this.onmessage({ data: JSON.stringify([this.#joinRef, ref, this.#topic, event, payload]) });
  }
  close() {
    this.readyState = 3;
    this.onclose({ code: 1006, wasClean: false });
  }
}

async function startReal() {
  FakeSocket.there = {};
  const realtime = new RealtimeClient("ws://realtime.test", { transport: FakeSocket as never, params: { apikey: "key" } });
  const real = {
    auth: client.auth,
    realtime,
    getChannels: () => realtime.getChannels(),
    channel: realtime.channel.bind(realtime),
    removeChannel: realtime.removeChannel.bind(realtime),
  };
  await start({ loadClient: async () => real as never });
  await pass(1);
}
const alex = (...tabs: [ref: string, editing: boolean][]) => ({
  [ALEX]: { metas: tabs.map(([phx_ref, editing]) => ({ phx_ref, editing })) },
});

test("with the real realtime-js: someone stops typing, has a second tab for a while, and leaves", async () => {
  await startReal();
  const server = FakeSocket.last;
  server.diff(alex(["1", false]), {});
  server.diff(alex(["2", true]), alex(["1", false]));
  expect(now()?.people).toEqual([{ id: ALEX, editing: true }]);
  server.diff(alex(["3", false]), alex(["2", true]));
  expect(now()?.people).toEqual([{ id: ALEX, editing: false }]);

  server.diff(alex(["4", true]), {});
  expect(now()?.people).toEqual([{ id: ALEX, editing: true }]);
  server.diff({}, alex(["4", true]));
  expect(now()?.people).toEqual([{ id: ALEX, editing: false }]);
  server.diff({}, alex(["3", false]));
  await pass(LEAVE_MS);
  expect(now()).toEqual({ people: [], known: true });
});

test("with the real realtime-js: after a lost connection only who is still there counts", async () => {
  await startReal();
  const first = FakeSocket.last;
  first.diff(alex(["1", false]), {});
  first.diff(alex(["2", true], ["3", false]), alex(["1", false]));

  // The tab that was typing is gone, the other one isn't, and there is a new one.
  FakeSocket.there = alex(["3", false], ["4", false]);
  first.close();
  await pass(LOST_MS - 1);
  expect(FakeSocket.last).not.toBe(first);
  expect(now()?.people).toEqual([{ id: ALEX, editing: false }]);

  FakeSocket.last.diff({}, alex(["4", false]));
  await pass(LEAVE_MS);
  expect(now()?.people).toEqual([{ id: ALEX, editing: false }]);
  FakeSocket.last.diff({}, alex(["3", false]));
  await pass(LEAVE_MS);
  expect(now()?.people).toEqual([]);
});
