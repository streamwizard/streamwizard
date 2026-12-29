import { beforeEach, expect, mock, test } from "bun:test";
import type { NeutralEvent } from "@repo/workflows/events/types";
import { Hono } from "hono";
import type { SavePhotoResult } from "./save-photo";

// /api/stream-photos through Hono. The user id comes from the token only.

const USER = "0e0e0000-0000-4000-8000-0000000000a1";
const NEIGHBOUR = "0e0e0000-0000-4000-8000-0000000000b2";
const PHOTO = "0e0e0000-0000-4000-8000-0000000000c3";

const realSentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({ ...realSentry, reportError: () => {} }));
const { createStreamPhotoRoutes } = await import("./routes");

let app: Hono;
let handedIn: { userId: string; event: NeutralEvent }[];
let saved: { bytes: number; open: boolean }[];
let result: SavePhotoResult;
let open: boolean;

beforeEach(() => {
  handedIn = [];
  saved = [];
  result = "ok";
  open = true;
  app = new Hono();
  app.use("*", async (c, next) => {
    const id = c.req.header("Authorization")?.replace("Bearer ", "");
    const user = id ? { id } : null;
    c.set("supabase" as never, { auth: { getUser: async () => ({ data: { user }, error: user ? null : { status: 401, code: "bad_jwt" } }) } } as never);
    await next();
  });
  app.route(
    "/api/stream-photos",
    createStreamPhotoRoutes({
      wait: async (id) => (id === PHOTO ? { userId: USER, open } : null),
      save: async ({ picture, wait }) => (saved.push({ bytes: picture.byteLength, open: wait.open }), result),
      handIn: async (userId, event) => handedIn.push({ userId, event }) > 0,
    }),
  );
});

const problem = async (body: unknown, { token = USER, id = PHOTO }: { token?: string | null; id?: string } = {}) =>
  (await app.request(`/api/stream-photos/${id}/problem`, { method: "POST", headers: token ? { Authorization: `Bearer ${token}` } : undefined, body: JSON.stringify(body) })).status;

test("the phone says why there is no photo, and the workflow that asked hears it", async () => {
  expect(await problem({ problem: "not_live" })).toBe(202);
  expect(handedIn).toMatchObject([{ userId: USER, event: { type: "phone.photo", data: { photoId: PHOTO, key: null, problem: "not_live" } } }]);
});

test("nobody ends somebody else's wait, or one that isn't there", async () => {
  expect(await problem({ problem: "not_live" }, { token: null })).toBe(401);
  expect(await problem({ problem: "not_live" }, { token: NEIGHBOUR })).toBe(404);
  expect(await problem({ problem: "not_live" }, { id: NEIGHBOUR })).toBe(404);
  expect(await problem({ problem: "no_room" })).toBe(400);
  expect(await problem({ problem: "not_live" }, { id: "x" })).toBe(400);
  expect(handedIn).toEqual([]);
});

const WEBP = Buffer.from("RIFF\x10\0\0\0WEBPVP8 \0\0\0\0\0\0\0\0", "latin1");

async function send(from: number, body: Uint8Array<ArrayBuffer>, { token = USER, id = PHOTO, size = WEBP.byteLength }: { token?: string | null; id?: string; size?: number } = {}) {
  const res = await app.request(`/api/stream-photos/${id}?from=${from}&size=${size}`, { method: "PUT", headers: token ? { Authorization: `Bearer ${token}` } : undefined, body });
  return [res.status, await res.json()];
}
const part = (from: number, to?: number) => new Uint8Array(WEBP.subarray(from, to));

test("a photo in two pieces is saved with the last one", async () => {
  expect(await send(0, part(0, 10))).toEqual([200, { have: 10, done: false }]);
  expect(await send(10, part(10))).toEqual([200, { have: 24, done: true }]);
  expect(saved).toEqual([{ bytes: 24, open: true }]);
});

test("a photo that comes late is kept too", async () => {
  open = false;
  expect(await send(0, part(0))).toEqual([200, { have: 24, done: true }]);
  expect(saved).toEqual([{ bytes: 24, open: false }]);
});

test("the last piece again is enough when saving went wrong for a moment", async () => {
  result = "unavailable";
  await send(0, part(0, 10));
  expect(await send(10, part(10))).toEqual([503, { error: "unavailable" }]);
  result = "ok";
  expect(await send(10, part(10))).toEqual([200, { have: 24, done: true }]);
});

test("only the photo's own streamer sends it, and only a picture", async () => {
  expect((await send(0, part(0), { token: null }))[0]).toBe(401);
  expect((await send(0, part(0), { token: NEIGHBOUR }))[0]).toBe(404);
  expect((await send(0, part(0), { id: NEIGHBOUR }))[0]).toBe(404);
  expect((await send(0, part(0), { size: 2_000_000 }))[0]).toBe(400);
  expect((await send(0, new Uint8Array(24)))[0]).toBe(422);
  expect(await send(10, part(10))).toEqual([200, { have: 0, done: false }]);
  result = "no_room";
  expect((await send(0, part(0)))[0]).toBe(409);
  expect(saved).toHaveLength(1);
});

test("once the workflow stopped waiting, a problem has nobody to tell", async () => {
  open = false;
  expect(await problem({ problem: "not_live" })).toBe(404);
});
