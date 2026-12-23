import { afterAll, expect, mock, test } from "bun:test";
import { AuthRetryableFetchError, AuthSessionMissingError } from "@supabase/supabase-js";

let signIn: { data: { user: { id: string } | null }; error: Error | null };

// Spread the real exports: bun shares module mocks across test files.
const realServer = { ...(await import("@repo/supabase/next/server")) };
mock.module("@repo/supabase/next/server", () => ({
  ...realServer,
  createClient: async () => ({ auth: { getUser: async () => signIn } }),
}));
afterAll(() => {
  mock.module("@repo/supabase/next/server", () => realServer);
});

const { getSessionUser } = await import("./session");

test("the signed-in user", async () => {
  signIn = { data: { user: { id: "user-1" } }, error: null };
  expect((await getSessionUser()).id).toBe("user-1");
});

test("a signed-out visitor goes to the login page", async () => {
  signIn = { data: { user: null }, error: new AuthSessionMissingError() };
  await expect(getSessionUser()).rejects.toMatchObject({ digest: expect.stringContaining("/login") });
});

test("an auth outage is an error, not a trip to the login page", async () => {
  const outage = new AuthRetryableFetchError("fetch failed", 0);
  signIn = { data: { user: null }, error: outage };
  await expect(getSessionUser()).rejects.toBe(outage);
});
