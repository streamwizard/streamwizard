import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";

spyOn(await import("@/lib/auth/admin-context"), "requireAdmin").mockResolvedValue("admin-user");
spyOn(await import("@/lib/admin-log/logged"), "logged").mockImplementation(((_u: unknown, _a: unknown, _t: unknown, run: () => unknown) => run()) as never);
const reported = spyOn(await import("@repo/sentry"), "reportError").mockImplementation(() => {});
const configs = spyOn(await import("@repo/supabase/queries/alerts/notification-config"), "getAlertNotificationConfigs");
const discord = await import("@repo/discord-api");
const sent = spyOn(discord, "sendDiscordChannelMessage").mockResolvedValue({ id: "1" });
const { env } = await import("@/lib/env");
const { sendTestNotification } = await import("./notifications");

const token = env.DISCORD_BOT_TOKEN;
beforeEach(() => {
  reported.mockClear();
  sent.mockClear();
  (env as { DISCORD_BOT_TOKEN?: string }).DISCORD_BOT_TOKEN = "stand-in";
});
afterAll(() => {
  (env as { DISCORD_BOT_TOKEN?: string }).DISCORD_BOT_TOKEN = token;
  mock.restore();
});

test("the test message goes to the saved channel", async () => {
  configs.mockResolvedValue([{ env: "staging", discord_channel_id: "42", discord_target: "channel" }] as never);
  expect(await sendTestNotification("staging", "discord")).toEqual({ ok: true, detail: "Sent to channel 42" });
});

test("settings that couldn't be read send nothing, and say so", async () => {
  const error = new Error("timeout");
  configs.mockRejectedValue(error);
  const result = await sendTestNotification("staging", "discord");
  expect(result).toMatchObject({ ok: false, detail: expect.stringContaining("Couldn't load the saved settings") });
  expect(sent).not.toHaveBeenCalled();
  expect(reported).toHaveBeenCalledWith(error, "alerts.test-notification");
});
