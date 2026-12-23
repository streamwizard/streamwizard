import { afterAll, expect, mock, spyOn, test } from "bun:test";

const update = spyOn(await import("@/actions/user/settings"), "updateUserPreferences");
const { saveUserPreferences } = await import("./save-user-preferences");

afterAll(() => {
  mock.restore();
});

const values = { discord_live_notifications: false };

test("resolves once the preferences are stored", async () => {
  update.mockResolvedValueOnce({ success: true, error: null });
  await saveUserPreferences(values);
  expect(update).toHaveBeenCalledWith(values);
});

test("a save the server refused rejects with its message", async () => {
  update.mockResolvedValueOnce({ success: false, error: "Couldn't save your preferences. Try again?" });
  await expect(saveUserPreferences(values)).rejects.toThrow("Couldn't save your preferences. Try again?");
});

test("a request without an answer rejects too", async () => {
  update.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await expect(saveUserPreferences(values)).rejects.toThrow("save again once you're back online");
});
