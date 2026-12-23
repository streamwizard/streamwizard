import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";

const realUser = { ...(await import("@repo/supabase/queries/users/user")) };
const store = mock(async () => {});
mock.module("@repo/supabase/queries/users/user", () => ({ ...realUser, updateUserPreferences: store }));

const auth = spyOn(await import("@/lib/auth"), "tryAuthContext");
spyOn(await import("@/lib/tracking/track"), "track").mockImplementation(async () => {});
const reported = spyOn(await import("@repo/sentry"), "reportError").mockImplementation(() => {});

const { updateUserPreferences } = await import("./settings");

const signedIn = { supabase: {}, user: { id: "user-1" }, broadcasterId: "1" } as never;
const values = { memes_enabled: false };

beforeEach(() => {
  auth.mockResolvedValue(signedIn);
  store.mockClear();
  reported.mockClear();
});
afterAll(() => {
  mock.restore();
  mock.module("@repo/supabase/queries/users/user", () => realUser);
});

test("a stored change answers success", async () => {
  expect(await updateUserPreferences(values)).toEqual({ success: true, error: null });
});

test("without a session nothing is stored and the answer says so", async () => {
  auth.mockResolvedValue(null);
  const { success, error } = await updateUserPreferences(values);
  expect(success).toBe(false);
  expect(error).toContain("Log in");
  expect(store).not.toHaveBeenCalled();
});

test("a failed write answers an error of our own and is reported", async () => {
  const dbError = new Error("duplicate key value");
  store.mockRejectedValueOnce(dbError);
  expect(await updateUserPreferences(values)).toEqual({
    success: false,
    error: "Couldn't save your preferences. Try again?",
  });
  expect(reported).toHaveBeenCalledTimes(1);
});
