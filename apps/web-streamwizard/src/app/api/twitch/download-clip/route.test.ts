import { afterAll, beforeAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { NextRequest } from "next/server";

const USER = { id: "user-1" };
let signedIn: boolean;
let lookups: [clipId: string, userId: string][];

const realServer = { ...(await import("@repo/supabase/next/server")) };
mock.module("@repo/supabase/next/server", () => ({
  ...realServer,
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: signedIn ? USER : null }, error: null }) },
  }),
}));

// The lookup answers "not found", so the route stops before it fetches video.
beforeAll(async () => {
  spyOn(await import("@/server/twitch/clip-download"), "getClipDownloadUrl").mockImplementation(async (clipId, userId) => {
    lookups.push([clipId, userId]);
    return { success: false, message: "Clip not found" };
  });
});
afterAll(() => {
  mock.restore();
  mock.module("@repo/supabase/next/server", () => realServer);
});

const { POST } = await import("./route");

async function post(body: unknown): Promise<number> {
  const request = new NextRequest("https://app.example/api/twitch/download-clip", {
    method: "POST",
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  return (await POST(request)).status;
}

beforeEach(() => {
  signedIn = true;
  lookups = [];
});

test("a signed-out request is refused before the body is read", async () => {
  signedIn = false;
  expect(await post({ clipId: "GoodClip-123_abc", layout: "landscape" })).toBe(401);
  expect(lookups).toEqual([]);
});

test("a valid clip id and layout are looked up for the signed-in user", async () => {
  await post({ clipId: "GoodClip-123_abc", layout: "portrait", broadcaster_id: "999" });
  expect(lookups).toEqual([["GoodClip-123_abc", USER.id]]);
});

test("a bad body is a 400 without a lookup", async () => {
  const bad: unknown[] = [
    "not json",
    null,
    {},
    { clipId: "GoodClip", layout: "square" },
    { clipId: "GoodClip" },
    { layout: "landscape" },
    { clipId: "bad id,or.(x)", layout: "landscape" },
    { clipId: "a".repeat(129), layout: "landscape" },
    { clipId: 42, layout: "landscape" },
    { clipId: ["GoodClip"], layout: "landscape" },
  ];
  for (const body of bad) expect(await post(body)).toBe(400);
  expect(lookups).toEqual([]);
});
