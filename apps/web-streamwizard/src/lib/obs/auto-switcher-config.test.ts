import { afterAll, expect, mock, test } from "bun:test";
import { createClient } from "@supabase/supabase-js";

let answer: () => Response;

// Spread the real exports: bun shares module mocks across test files.
const realServer = { ...(await import("@repo/supabase/next/server")) };
mock.module("@repo/supabase/next/server", () => ({
  ...realServer,
  createClient: async () =>
    createClient("http://db.test", "key", {
      global: { fetch: (async () => answer()) as unknown as typeof fetch },
    }),
}));
afterAll(() => {
  mock.module("@repo/supabase/next/server", () => realServer);
});

const { getAutoSwitcherConfig } = await import("./auto-switcher-config");

test("the saved settings, or null before the first save", async () => {
  answer = () => Response.json([{ user_id: "user-1", enabled: true }]);
  expect(await getAutoSwitcherConfig()).toMatchObject({ user_id: "user-1", enabled: true });
  answer = () => Response.json([]);
  expect(await getAutoSwitcherConfig()).toBeNull();
});

test("a failed read throws, so no form opens with default settings", async () => {
  answer = () => Response.json({ message: "boom" }, { status: 500 });
  await expect(getAutoSwitcherConfig()).rejects.toMatchObject({ message: "boom" });
});
