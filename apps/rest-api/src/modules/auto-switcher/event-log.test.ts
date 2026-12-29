import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";

mock.module("@repo/supabase", () => ({ supabase: {} }));
const reported = spyOn(await import("@repo/sentry"), "reportError").mockImplementation(() => {});
const broadcaster = spyOn(await import("@repo/supabase/queries/users/user"), "getTwitchUserIdByUserId");
const { streamEventsLogger } = await import("@repo/logger");
const insert = spyOn(streamEventsLogger, "logStreamwizardEvent");
const { logSwitchEvent } = await import("./event-log");

const USER = "4f1b6a52-6a43-4b8e-9d0e-000000000001";
const entry = { at: 1, from_scene: "Live", to_scene: "Low", reason: "auto_fallback", detail: "", session_id: "s1", label: null } as never;

beforeEach(() => {
  reported.mockClear();
  broadcaster.mockResolvedValue("123");
  insert.mockReset();
});
afterAll(() => mock.restore());

test("a switch that couldn't be stored is reported, and doesn't fail the transition", async () => {
  const error = new Error("upstream timeout");
  insert.mockRejectedValue(error);
  await logSwitchEvent(USER, entry, null);
  expect(reported).toHaveBeenCalledWith(error, "auto-switcher.log-switch", { userId: USER });
});

test("a streamer who isn't live, or has no Twitch channel, is nothing to report", async () => {
  insert.mockResolvedValue(false);
  await logSwitchEvent(USER, entry, null);
  broadcaster.mockResolvedValue(null);
  await logSwitchEvent(USER, entry, null);
  expect(insert).toHaveBeenCalledTimes(1);
  expect(reported).not.toHaveBeenCalled();
});
