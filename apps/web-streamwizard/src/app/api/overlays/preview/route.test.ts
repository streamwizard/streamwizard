import { afterAll, beforeAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { NextRequest } from "next/server";

const USER = { id: "user-1" };
let lookups: [clipId: string, userId: string][];

const realServer = { ...(await import("@repo/supabase/next/server")) };
mock.module("@repo/supabase/next/server", () => ({
  ...realServer,
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: USER }, error: null }) } }),
}));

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
  const request = new NextRequest("https://app.example/api/overlays/preview", {
    method: "POST",
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  return (await POST(request)).status;
}

beforeEach(() => {
  lookups = [];
});

test("a valid clip id is looked up for the signed-in user", async () => {
  await post({ clipId: "GoodClip-123_abc" });
  expect(lookups).toEqual([["GoodClip-123_abc", USER.id]]);
});

test("a bad body is a 400 without a lookup", async () => {
  const bad: unknown[] = ["not json", null, {}, { clipId: "" }, { clipId: "bad id" }, { clipId: "a".repeat(129) }, { clipId: 42 }];
  for (const body of bad) expect(await post(body)).toBe(400);
  expect(lookups).toEqual([]);
});
