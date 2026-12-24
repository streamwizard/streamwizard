import { beforeEach, expect, it } from "bun:test";
import {
  addInstance,
  answer,
  call,
  db,
  failPayment,
  feeds,
  INSTANCE_A,
  INSTANCE_B,
  INVALID_TOKEN,
  LOST_ACCESS,
  NO_ACCESS,
  open,
  reports,
  resetPluginApi,
  revokeInstance,
  unknownToken,
  USER_A,
  USER_B,
} from "./plugin-api.fixture";

const MAIN = "feed0000-0000-4000-8000-0000000000a1";
const BACKPACK = "feed0000-0000-4000-8000-0000000000a2";
const OF_B = "feed0000-0000-4000-8000-0000000000b1";

beforeEach(() => {
  resetPluginApi();
  db.outputKeys = [
    { id: MAIN, label: "Main cam", user_id: USER_A, output_key: "out-a-1" },
    { id: OF_B, label: "B cam", user_id: USER_B, output_key: "out-b-1" },
    { id: BACKPACK, label: "Backpack", user_id: USER_A, output_key: "out-a-2" },
  ];
});

it("lists the account's own feeds in their order: id and name, never the key", async () => {
  const res = await feeds();
  expect(res.status).toBe(200);
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(await res.json()).toEqual({
    feeds: [
      { id: MAIN, name: "Main cam" },
      { id: BACKPACK, name: "Backpack" },
    ],
  });
  expect(await answer(feeds(INSTANCE_B))).toEqual({ status: 200, body: { feeds: [{ id: OF_B, name: "B cam" }] } });
});

it("an account without feeds gets an empty list", async () => {
  db.outputKeys = [];
  expect(await answer(feeds())).toEqual({ status: 200, body: { feeds: [] } });
});

it("sends every name in a form the plugin takes", async () => {
  // crates/plugin-auth, src/answer.rs: at most 256 characters, none of them a control character.
  db.outputKeys = [
    { id: MAIN, label: "Main\tcam\u0085", user_id: USER_A, output_key: "out-a-1" },
    { id: BACKPACK, label: "\u{1F3A5}".repeat(300), user_id: USER_A, output_key: "out-a-2" },
  ];
  expect(await answer(feeds())).toEqual({
    status: 200,
    body: {
      feeds: [
        { id: MAIN, name: "Main cam " },
        { id: BACKPACK, name: "\u{1F3A5}".repeat(256) },
      ],
    },
  });
});

it("one 401 for a revoked, unknown, malformed or missing token", async () => {
  revokeInstance(INSTANCE_A);
  expect(await answer(feeds())).toEqual(INVALID_TOKEN);
  for (const auth of [unknownToken(), "Bearer swlp_short", null]) {
    const res = await call("GET", "/feeds", { auth });
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await answer(Promise.resolve(res))).toEqual(INVALID_TOKEN);
  }
});

it("still answers after a failed payment", async () => {
  failPayment(USER_A);
  expect((await feeds()).status).toBe(200);
});

it.each(LOST_ACCESS)("403 for an account when %s", async (_why, loseAccess) => {
  loseAccess();
  expect(await answer(feeds())).toEqual(NO_ACCESS);
});

it("a read that fails is a 500, never a 401 or 403 or an empty list", async () => {
  for (const what of ["token", "plan", "ban", "profile", "feeds"] as const) {
    db.failing = new Set([what]);
    expect(await answer(feeds())).toEqual({ status: 500, body: { error: "Could not list the feeds" } });
  }
  expect(reports.map((r) => [r.context, r.extra])).toEqual([
    ["plugin-sessions.check-token", undefined],
    ...Array(4).fill(["plugin-feeds.list", { instanceId: INSTANCE_A }]),
  ]);
});

it("the names of the instance and the account in a new session are in that form too", async () => {
  const NAMED = "1a570000-0000-4000-8000-0000000000c1";
  addInstance(NAMED, USER_A, "PC\nupstairs");
  db.names.set(USER_A, "a\u0000b");
  expect(await open(NAMED)).toMatchObject({ instance: { name: "PC upstairs" }, account: { display_name: "a b" } });
});
