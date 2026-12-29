import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";

const realUser = { ...(await import("@repo/supabase/queries/users/user")) };
const store = mock(async () => {});
mock.module("@repo/supabase/queries/users/user", () => ({ ...realUser, updateUserPreferences: store }));

const realCache = { ...(await import("next/cache")) };
const revalidateTag = mock((_tag: string, _options: unknown) => {});
const revalidatePath = mock((_path: string, _type?: string) => {});
mock.module("next/cache", () => ({ ...realCache, revalidateTag, revalidatePath }));

const auth = spyOn(await import("@/lib/auth"), "tryAuthContext");
spyOn(await import("@/lib/tracking/track"), "track").mockImplementation(async () => {});
const reported = spyOn(await import("@repo/sentry"), "reportError").mockImplementation(() => {});

const { updateUserPreferences } = await import("./settings");

const signedIn = { supabase: {}, user: { id: "user-1" }, broadcasterId: "1" } as never;
const values = { memes_enabled: false };

beforeEach(() => {
  auth.mockResolvedValue(signedIn);
  store.mockClear();
  revalidateTag.mockClear();
  revalidatePath.mockClear();
  reported.mockClear();
});
afterAll(() => {
  mock.restore();
  mock.module("@repo/supabase/queries/users/user", () => realUser);
  mock.module("next/cache", () => realCache);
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

test("switching clips off takes them off the public pages right away", async () => {
  await updateUserPreferences({ show_clips_publicly: false });
  expect(store).toHaveBeenCalledWith({}, "user-1", { show_clips_publicly: false });
  expect(revalidateTag.mock.calls).toEqual([["showcase-clips", { expire: 0 }]]);
});

test("other saves leave the public pages' clips alone", async () => {
  await updateUserPreferences({ memes_enabled: true, show_clips_publicly: true });
  expect(revalidateTag).not.toHaveBeenCalled();
});

test("the switch for stream stats shows in the menu without a reload", async () => {
  await updateUserPreferences({ show_stream_stats: true });
  expect(revalidatePath.mock.calls).toEqual([["/dashboard", "layout"]]);
  revalidatePath.mockClear();
  await updateUserPreferences({ memes_enabled: true });
  expect(revalidatePath).not.toHaveBeenCalled();
});
