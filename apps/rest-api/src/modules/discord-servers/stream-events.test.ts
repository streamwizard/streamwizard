import { afterEach, beforeEach, expect, it, mock, spyOn } from "bun:test";

// One failing part of what a stream does in Discord servers, next to the others.

const env: { DISCORD_BOT_TOKEN?: string } = {};
const reported = mock((_error: unknown, _context: string, _extra: unknown) => {});
mock.module("@/env", () => ({ env }));
mock.module("@repo/sentry", () => ({ reportError: reported }));
mock.module("@repo/supabase", () => ({ supabase: {} }));

const announce = await import("./alerts/announce");
const end = await import("./alerts/end");
const update = await import("./alerts/update");
const recap = await import("./recap/stream-hooks");
const liveRole = await import("./roles/live-role");
const { backgroundWork } = await import("@/lib/background-work");
const events = await import("./stream-events");

const START = {
  ...{ broadcasterId: "b1", userId: "u1", login: "ann", name: "Ann", streamId: "s1", startedAt: new Date(0) },
  ...{ title: "Title", categoryId: "42", category: "Chess" },
};
const END = { broadcasterId: "b1", userId: "u1", streamId: "s1", endedAt: new Date(1) };

let done: [string, unknown][];
beforeEach(() => {
  env.DISCORD_BOT_TOKEN = "token";
  done = [];
  reported.mockClear();
  const step = (name: string) => async (given: unknown) => void done.push([name, given]);
  spyOn(announce, "announceLive").mockImplementation(step("alert"));
  spyOn(update, "updateLive").mockImplementation(step("update"));
  spyOn(end, "endLive").mockImplementation(step("alert over"));
  spyOn(liveRole, "liveRoleOnStreamStart").mockImplementation(step("role"));
  spyOn(liveRole, "liveRoleOnStreamEnd").mockImplementation(step("role over"));
  spyOn(recap, "recapOnStreamStart").mockImplementation(step("recap"));
  spyOn(recap, "recapOnStreamEnd").mockImplementation(step("recap over"));
});
afterEach(() => void mock.restore());

const settled = async () => {
  while (backgroundWork.running().length > 0) await new Promise((resolve) => setTimeout(resolve, 0));
};

it("tells the alerts, the live role and the recap about a start and an end", async () => {
  events.discordServersOnStreamStart(START);
  events.discordServersOnStreamEnd(END);
  events.discordServersOnChannelUpdate(START);
  await settled();
  expect(done).toEqual([
    ...["alert", "role", "recap"].map((name): [string, unknown] => [name, START]),
    ...["alert over", "role over", "recap over"].map((name): [string, unknown] => [name, END]),
    ["update", START],
  ]);
});

it("reports a part that fails, and does the others", async () => {
  spyOn(announce, "announceLive").mockRejectedValue(new Error("database down"));
  events.discordServersOnStreamStart(START);
  await settled();
  expect(done.map(([name]) => name)).toEqual(["role", "recap"]);
  expect(reported.mock.calls.map(([, context, extra]) => [context, extra])).toEqual([
    ["discord-servers.stream-start.alerts", { userId: "u1", streamId: "s1" }],
  ]);
});

it("does nothing without the bot's token", async () => {
  env.DISCORD_BOT_TOKEN = undefined;
  events.discordServersOnStreamStart(START);
  events.discordServersOnStreamEnd(END);
  events.discordServersOnChannelUpdate(START);
  await settled();
  expect(done).toEqual([]);
});
