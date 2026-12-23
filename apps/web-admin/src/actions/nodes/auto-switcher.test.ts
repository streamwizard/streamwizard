import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";

const USER = "0b8f6f0e-6a52-4c1e-9a53-3f8f0f9f3a10";
spyOn(await import("@/lib/auth/assert-admin"), "assertAdmin").mockResolvedValue("admin-user");
const reported = spyOn(await import("@repo/sentry"), "reportError").mockImplementation(() => {});
const select = spyOn(await import("@repo/supabase/queries/irl/auto-switcher"), "selectAutoSwitcherConfig");
type Answer = Awaited<ReturnType<typeof select>>;
const { getAutoSwitcherConfigForUser } = await import("./auto-switcher");

beforeEach(() => reported.mockClear());
afterAll(() => mock.restore());

test("a streamer without settings is not an error", async () => {
  select.mockResolvedValue({ data: null, error: null } as Answer);
  expect(await getAutoSwitcherConfigForUser(USER)).toEqual({ data: null, error: null });
  expect(reported).not.toHaveBeenCalled();
});

test("settings that couldn't be read say so, and are reported", async () => {
  const failure = { message: "timeout" };
  const read = [
    () => select.mockResolvedValue({ data: null, error: failure } as Answer),
    () => select.mockRejectedValue(failure),
  ];
  for (const fail of read) {
    reported.mockClear();
    fail();
    expect(await getAutoSwitcherConfigForUser(USER)).toEqual({ data: null, error: expect.stringContaining("Couldn't load") });
    expect(reported).toHaveBeenCalledWith(failure, "auto-switcher.get", { userId: USER });
  }
});

test("a user id that isn't one never reaches the database", async () => {
  select.mockClear();
  expect((await getAutoSwitcherConfigForUser("nope")).error).toBeTruthy();
  expect(select).not.toHaveBeenCalled();
});
