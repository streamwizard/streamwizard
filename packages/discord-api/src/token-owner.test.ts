import { afterAll, expect, spyOn, test } from "bun:test";
import { getDiscordTokenConnections, getDiscordTokenOwner } from "./index";

const fetchSpy = spyOn(globalThis, "fetch");
afterAll(() => fetchSpy.mockRestore());
const answer = (body: unknown, status = 200) => fetchSpy.mockResolvedValueOnce(Response.json(body, { status }));

test("asks Discord whose token it is, with the user's own token", async () => {
  answer({ id: "500000000000000001", username: "streamer", email: "streamer@example.com" });
  expect(await getDiscordTokenOwner("user-token")).toEqual({ id: "500000000000000001", email: "streamer@example.com" });
  const [url, init] = fetchSpy.mock.calls.at(-1)!;
  expect(url).toBe("https://discord.com/api/v10/users/@me");
  expect(new Headers(init?.headers).get("authorization")).toBe("Bearer user-token");
  expect(new Headers(init?.headers).get("user-agent")).toStartWith("DiscordBot (");
});

test("gives no address when Discord gives none", async () => {
  answer({ id: "500000000000000001", email: null });
  expect(await getDiscordTokenOwner("user-token")).toEqual({ id: "500000000000000001", email: null });
});

test("throws when Discord doesn't take the token or names nobody", async () => {
  answer({ message: "401: Unauthorized", code: 0 }, 401);
  await expect(getDiscordTokenOwner("other")).rejects.toThrow("401");
  answer({ message: "ok" });
  await expect(getDiscordTokenOwner("other")).rejects.toThrow("no id");
});

test("lists what somebody connected, and calls it verified only when Discord does", async () => {
  answer([
    { type: "twitch", id: "1001", name: "streamer", verified: true, revoked: false, visibility: 1 },
    { type: "twitch", id: "1002", name: "old", verified: true, revoked: true },
    { type: "twitch", id: "1003", name: "unproven", verified: false },
    { type: "steam", id: "7", name: "player" },
  ]);
  expect(await getDiscordTokenConnections("user-token")).toEqual([
    { type: "twitch", id: "1001", name: "streamer", verified: true, revoked: false },
    { type: "twitch", id: "1002", name: "old", verified: true, revoked: true },
    { type: "twitch", id: "1003", name: "unproven", verified: false, revoked: false },
    { type: "steam", id: "7", name: "player", verified: false, revoked: false },
  ]);
  const [url, init] = fetchSpy.mock.calls.at(-1)!;
  expect(url).toBe("https://discord.com/api/v10/users/@me/connections");
  expect(new Headers(init?.headers).get("authorization")).toBe("Bearer user-token");
});

test("an answer that isn't a list of connections is an error, not nothing connected", async () => {
  answer({ message: "401: Unauthorized", code: 0 }, 401);
  await expect(getDiscordTokenConnections("other")).rejects.toThrow("401");
  for (const body of [{ message: "ok" }, null, [null], [{ type: "twitch", verified: true }], [{ type: "twitch", id: 5, name: "x" }]]) {
    answer(body);
    await expect(getDiscordTokenConnections("other")).rejects.toThrow("lookup gave");
  }
});
