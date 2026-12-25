import { afterEach, expect, it, mock, spyOn } from "bun:test";

mock.module("@repo/supabase", () => ({ supabase: {} }));
const asked: number[] = [];
mock.module("@repo/twitch-api", () => ({
  TwitchApi: class {
    search = {
      lookupUsers: async (ids: string[]) => {
        asked.push(ids.length);
        return ids
          .filter((id) => id !== "banned")
          .map((id) => ({ id, login: `login${id}`, display_name: `Name ${id}`, profile_image_url: id === "1" ? "" : `https://pictures/${id}` }));
      },
    };
  },
}));
const alertQueries = await import("@repo/supabase/queries/discord/servers/alerts");
const { refreshAlertNames } = await import("./names");

afterEach(() => void mock.restore());

it("writes every channel's current name, login and picture, and keeps what we have of one Twitch doesn't give", async () => {
  const written = new Map<string, unknown>();
  spyOn(alertQueries, "listTargetBroadcasterIds").mockResolvedValue(["banned", ...Array.from({ length: 120 }, (_, id) => String(id))]);
  spyOn(alertQueries, "updateTargetBroadcaster").mockImplementation(async (_, id, channel) => void written.set(id, channel));

  expect(await refreshAlertNames()).toBe(120);
  expect(asked).toEqual([100, 21]);
  expect(written.has("banned")).toBe(false);
  expect(written.get("1")).toEqual({ login: "login1", name: "Name 1", avatarUrl: null });
  expect(written.get("119")).toEqual({ login: "login119", name: "Name 119", avatarUrl: "https://pictures/119" });
});
