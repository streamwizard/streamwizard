import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import {
  addKey,
  answerOf,
  call,
  create,
  created,
  db,
  end,
  KEY_A1,
  KEY_A2,
  KEY_B1,
  queriesOf,
  renew,
  resetLive,
  unknownKey,
  userId,
} from "./live.fixture";

// How often a phone may ask for a session, renew one and list the keys.

const NOW = Date.parse("2026-11-20T12:00:00Z");
const SECOND = 1000;
const MINUTE = 60 * SECOND;
let now: number;
const wait = (ms: number) => setSystemTime(new Date((now += ms)));

beforeEach(() => {
  resetLive();
  now = NOW;
  wait(0);
});
afterEach(() => void setSystemTime());

/** The status, and the seconds to wait that come with a 429. */
async function outcome(res: Response | Promise<Response>): Promise<number | string> {
  const { status, headers } = await res;
  return status === 429 ? `429, ${headers.get("Retry-After")} s` : status;
}
const withKey = (stream_key_id: string, options?: Parameters<typeof create>[1]) =>
  outcome(create({ stream_key_id }, options));
const guess = (i: number, options?: Parameters<typeof create>[1]) => withKey(unknownKey(i), options);

test("5 new sessions a minute with one key, 10 with one account", async () => {
  for (let i = 0; i < 5; i++) expect(await withKey(KEY_A1)).toBe(201);
  expect(await withKey(KEY_A1)).toBe("429, 60 s");
  // That one counted for the account too.
  for (let i = 0; i < 4; i++) expect(await withKey(KEY_A2)).toBe(201);
  wait(15 * SECOND);
  expect(await withKey(KEY_A2)).toBe("429, 45 s");
  expect(await withKey(KEY_B1, { user: 2 })).toBe(201);
  wait(46 * SECOND);
  expect(await withKey(KEY_A2)).toBe(201);
});

/** `count` streamers with a plan and one key each. */
function streamers(count: number): { user: number; key: string }[] {
  return Array.from({ length: count }, (_, i) => {
    const streamer = { user: 500 + i, key: `4e440000-0000-4000-8000-0000000005${String(i).padStart(2, "0")}` };
    addKey(streamer.key, userId(streamer.user));
    db.withPlan.add(userId(streamer.user));
    return streamer;
  });
}

test("30 new sessions a minute from one address, whoever asks", async () => {
  const ip = "203.0.113.60";
  for (const { user, key } of streamers(30)) expect(await withKey(key, { user, ip })).toBe(201);
  expect(await withKey(KEY_A1, { ip })).toBe("429, 60 s");
  expect(await withKey(KEY_A1, { ip: "203.0.113.61" })).toBe(201);
});

test("a 429 reads nothing", async () => {
  for (let i = 0; i < 10; i++) await create({});
  db.queries = [];
  expect(await answerOf(await create({}))).toEqual([429, { error: "Too many attempts. Try again later." }]);
  expect(db.queries).toEqual([]);
});

// Seven seconds apart, so that only the limit on keys that aren't the account's counts.
test("10 keys that aren't the account's in 10 minutes, and then its own neither", async () => {
  for (let i = 0; i < 10; i++, wait(7 * SECOND)) expect(await guess(i)).toBe(403);
  expect(await withKey(KEY_A1)).toBe(`429, ${600 - 70} s`);
  expect(await withKey(KEY_B1, { user: 2 })).toBe(201);
  wait(10 * MINUTE);
  expect(await withKey(KEY_A1)).toBe(201);
});

test("20 of those from one address, and then nothing is read for it any more", async () => {
  const ip = "203.0.113.70";
  for (const [i, { user }] of streamers(20).entries()) expect(await guess(i, { user, ip })).toBe(403);
  expect(await withKey(KEY_B1, { user: 2, ip })).toBe("429, 600 s");
  expect(queriesOf("listActiveIngestKeysForUser")).toBe(20);
  expect(await withKey(KEY_B1, { user: 2, ip: "203.0.113.71" })).toBe(201);
});

test("those that come at the same time all count, for the account and for the address", async () => {
  const ip = "203.0.113.72";
  const answers = await Promise.all(streamers(20).map(({ user }, i) => guess(i, { user, ip })));
  expect(new Set(answers)).toEqual(new Set([403]));
  expect(await withKey(KEY_B1, { user: 2, ip })).toBe("429, 600 s");
  await Promise.all(Array.from({ length: 10 }, (_, i) => guess(i)));
  wait(61 * SECOND);
  expect(await withKey(KEY_A1)).toBe("429, 539 s");
});

test("streamers behind one address who start at the same time don't hold each other up", async () => {
  const ip = "203.0.113.73";
  const answers = await Promise.all(streamers(25).map(({ user, key }) => withKey(key, { user, ip })));
  expect(answers).toEqual(Array(25).fill(201));
});

test("accounts without a plan use up their own tries, not those of their address", async () => {
  const ip = "203.0.113.74";
  for (const user of [200, 201]) for (let i = 0; i < 10; i++) expect(await outcome(create({}, { user, ip }))).toBe(403);
  expect(await withKey(KEY_A1, { ip })).toBe(201);
  wait(61 * SECOND);
  expect(await outcome(create({}, { user: 200, ip }))).toBe("429, 539 s");
});

test("the account's own key, no key to pick and a database that fails don't count as one of those", async () => {
  for (let i = 0; i < 9; i++, wait(7 * SECOND)) expect(await guess(i)).toBe(403);
  expect(await withKey(KEY_A1)).toBe(201);
  for (let i = 0; i < 3; i++, wait(7 * SECOND)) expect(await outcome(create({}))).toBe(422);
  db.failing.add("listActiveIngestKeysForUser");
  for (let i = 0; i < 3; i++, wait(7 * SECOND)) expect(await guess(98)).toBe(500);
  db.failing.clear();
  expect(await guess(98)).toBe(403);
  expect(await guess(99)).toStartWith("429");
});

test("10 renewals a minute, one that finds nothing included", async () => {
  const { session_id } = await created();
  for (let i = 0; i < 9; i++) expect(await outcome(renew(session_id))).toBe(200);
  expect(await outcome(renew("00000000000000ff"))).toBe(404);
  wait(15 * SECOND);
  expect(await outcome(renew(session_id))).toBe("429, 45 s");
  expect(queriesOf("renewLiveSessionForUser")).toBe(10);
  const other = await created({ stream_key_id: KEY_B1 }, { user: 2 });
  expect(await outcome(renew(other.session_id, 2))).toBe(200);
  wait(46 * SECOND);
  expect(await outcome(renew(session_id))).toBe(200);
});

test("30 ends a minute, one that finds nothing included", async () => {
  const { session_id } = await created();
  for (let i = 0; i < 29; i++) expect(await outcome(end("00000000000000ff"))).toBe(404);
  expect(await outcome(end(session_id))).toBe(204);
  expect(await outcome(end(session_id))).toBe("429, 60 s");
  expect(queriesOf("endLiveSessionForUser")).toBe(30);
  expect(await outcome(end("00000000000000ff", 2))).toBe(404);
  wait(61 * SECOND);
  expect(await outcome(end(session_id))).toBe(204);
});

test.each(["/keys", "/regions", "/cloud-obs"])("GET %s 30 times a minute", async (path) => {
  for (let i = 0; i < 30; i++) expect(await outcome(call("GET", path))).toBe(200);
  expect(await outcome(call("GET", path))).toBe("429, 60 s");
  expect(await outcome(call("GET", path, { user: 2 }))).toBe(200);
});
