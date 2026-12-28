import { beforeEach, expect, test } from "bun:test";
import { type CommandUse, createCommandRunner } from "./run";
import type { Command } from "./schema";
import { chatter, command, fakeTwitch, member, STREAMER, twitchSays } from "./test-support";
import type { CommandPerson } from "./who";

const NOW = Date.parse("2027-01-01T00:00:00Z");
let clock = NOW;
let writes: unknown[][] = [];
let values: Record<string, unknown> = {};
let run: ReturnType<typeof createCommandRunner>;

beforeEach(() => {
  clock = NOW;
  writes = [];
  values = { deaths: 3, points: 10 };
  Object.assign(twitchSays, { away: false, calls: [], followedAt: {}, moderators: [], vips: [], editors: [], hidden: [], subscribers: [], startedAt: null, title: "Evening stream" });
  const gone = (key: string) => {
    if (!(key in values)) throw Object.assign(new Error("no definition"), { code: "P0002" });
  };
  run = createCommandRunner({
    twitch: () => fakeTwitch,
    channelValues: {
      get: async (_user, key) => values[key] ?? null,
      increment: async (_user, key, by = 1, options) => {
        writes.push(["channel", key, by, options?.opId]);
        values[key] = Number(values[key] ?? 0) + by;
        return { key, value: values[key], updatedAt: "" };
      },
    },
    viewerValues: {
      get: async (_user, key) => (gone(key), { value: values[key], exists: true }),
      increment: async (_user, key, viewer, by, options) => {
        gone(key);
        writes.push([viewer.id, key, by, options?.opId]);
        values[key] = Number(values[key]) + by;
        return { value: values[key], exists: true };
      },
    },
    editCommands: async (_user, text) => `edited: ${text}`,
    now: () => clock,
  });
});

const use = (used: Command, person: CommandPerson, patch: Partial<CommandUse> = {}) =>
  run({ command: used, all: [used], userId: "user", broadcasterId: STREAMER, person, personId: "me", text: "", useId: "m1", ...patch });
const said = (text: string) => ({ kind: "answer" as const, text });

test("the same command answers on both platforms, each with its own name", async () => {
  const hi = command({ answer: "Hi {{ event.name }}, {{ event.text }}", cooldown: { globalSeconds: 0, userSeconds: 0 } });
  expect(await use(hi, chatter("7"), { text: "yo" })).toEqual(said("Hi Name7, yo"));
  expect(await use(hi, member(), { text: "yo" })).toEqual(said("Hi Member, yo"));
  expect(twitchSays.calls).toEqual([]);
});

test("who can use it is checked per platform", async () => {
  const mods = command({
    twitchWho: { roles: ["moderator"] },
    discordWho: { everyone: false, roleIds: ["55"], twitchRoles: ["moderator"] },
    cooldown: { globalSeconds: 0, userSeconds: 0 },
  });
  twitchSays.moderators = ["7"];
  expect((await use(mods, chatter("7"))).kind).toBe("not_allowed");
  expect((await use(mods, chatter("7", ["moderator"]))).kind).toBe("answer");
  expect((await use(mods, chatter(STREAMER))).kind).toBe("answer");
  expect((await use(mods, member(null, { roleIds: ["55"] }))).kind).toBe("answer");
  expect((await use(mods, member("7"))).kind).toBe("answer");
  expect((await use(mods, member("8"))).kind).toBe("not_allowed");
  expect((await use(mods, member())).kind).toBe("not_linked");
  expect((await use(mods, member(null, { isOwner: true }))).kind).toBe("answer");
  expect((await use(mods, member(STREAMER))).kind).toBe("answer");
});

test("only roles picked: somebody without one is told no, not to connect Twitch", async () => {
  const role = command({ discordWho: { everyone: false, roleIds: ["55"] } });
  expect((await use(role, member())).kind).toBe("not_allowed");
});

test("followers, subscribers and VIPs through the connected account", async () => {
  Object.assign(twitchSays, { followedAt: { "7": "2026-01-01T00:00:00Z" }, subscribers: ["8"], vips: ["9"] });
  const open = { globalSeconds: 0, userSeconds: 0 };
  for (const [role, id] of [["follower", "7"], ["subscriber", "8"], ["vip", "9"]] as const) {
    const some = command({ discordWho: { everyone: false, twitchRoles: [role] }, cooldown: open });
    expect([role, (await use(some, member(id))).kind]).toEqual([role, "answer"]);
    expect([role, (await use(some, member("6"))).kind]).toEqual([role, "not_allowed"]);
  }
});

test("follow age and sub tier count in Discord too", async () => {
  Object.assign(twitchSays, { followedAt: { "7": "2020-01-01T00:00:00Z", "8": new Date(clock - 5 * 86_400_000).toISOString() }, subscribers: ["7"] });
  const cooldown = { globalSeconds: 0, userSeconds: 0 };
  const loyal = command({ discordWho: { everyone: false, twitchRoles: ["follower"], minFollowDays: 30 }, cooldown });
  expect([(await use(loyal, member("7"))).kind, (await use(loyal, member("8"))).kind]).toEqual(["answer", "not_allowed"]);
  const tier = (minSubTier: "1" | "3") => command({ discordWho: { everyone: false, twitchRoles: ["subscriber"], minSubTier }, cooldown });
  expect([(await use(tier("1"), member("7"))).kind, (await use(tier("3"), member("7"))).kind]).toEqual(["answer", "not_allowed"]);
});

test("editors have no badge, so they are looked up on both platforms", async () => {
  twitchSays.editors = ["7"];
  const editors = command({ twitchWho: { roles: ["editor"] }, discordWho: { everyone: false, twitchRoles: ["editor"] }, cooldown: { globalSeconds: 0, userSeconds: 0 } });
  for (const person of [chatter, member]) expect([(await use(editors, person("7"))).kind, (await use(editors, person("8"))).kind]).toEqual(["answer", "not_allowed"]);
  // The whole list, asked once.
  expect(twitchSays.calls).toEqual(["editors"]);
});

test("a role we may not look up yet doesn't stop somebody with another one, and is never a no", async () => {
  Object.assign(twitchSays, { hidden: ["moderator"], vips: ["7"] });
  const some = command({ discordWho: { everyone: false, twitchRoles: ["moderator", "vip"] } });
  expect((await use(some, member("7"))).kind).toBe("answer");
  await expect(use(some, member("8"))).rejects.toThrow("503");
});

test("not linked: nothing counts and no cooldown starts", async () => {
  const points = command({ answer: "{{ viewer.points }}", counts: { scope: "viewer", key: "points", by: 5 } });
  expect(await use(points, member())).toEqual({ kind: "not_linked" });
  expect(writes).toEqual([]);
  expect(await use(points, member("7"))).toEqual(said("15"));
  expect(writes).toEqual([["7", "points", 5, "command:m1"]]);
});

test("counting shows the new number, and a value that is gone leaves a gap", async () => {
  expect(await use(command({ answer: "Deaths: {{ state.deaths }}", counts: { scope: "channel", key: "deaths", by: 1 } }), chatter("7"))).toEqual(said("Deaths: 4"));
  expect(await use(command({ answer: 'You have {{ viewer.old | "no" }} points', counts: { scope: "viewer", key: "old", by: 1 } }), chatter("7"))).toEqual(said("You have no points"));
});

test("the cooldown is for everyone and per person", async () => {
  const both = command({ cooldown: { globalSeconds: 5, userSeconds: 60 } });
  expect((await use(both, chatter("7"))).kind).toBe("answer");
  expect((await use(both, chatter("8"), { personId: "other" })).kind).toBe("cooling_down");
  clock += 6_000;
  expect((await use(both, chatter("7"))).kind).toBe("cooling_down");
  expect((await use(both, chatter("8"), { personId: "other" })).kind).toBe("answer");
});

test("Twitch away is an error, never a no, and the next try works", async () => {
  const followage = command({ builtin: "followage", answer: null });
  twitchSays.away = true;
  await expect(use(followage, member("7"))).rejects.toThrow("503");
  const vips = command({ discordWho: { everyone: false, twitchRoles: ["vip"] } });
  await expect(use(vips, member("7"))).rejects.toThrow("503");
  twitchSays.away = false;
  twitchSays.followedAt = { "7": "2026-01-01T00:00:00Z" };
  expect(await use(followage, member("7"))).toEqual(said("Member has followed Streamer for 1 year."));
});

test("a default command says something else when there is nothing to show", async () => {
  expect(await use(command({ builtin: "followage", answer: null }), chatter("7"))).toEqual(said("Name7 doesn't follow Streamer yet."));
  expect(await use(command({ builtin: "uptime", answer: null }), chatter("7"))).toEqual(said("Streamer isn't live right now."));
});

test("only while live", async () => {
  const live = command({ activeWhen: "live", counts: { scope: "channel", key: "deaths", by: 1 } });
  expect(await use(live, chatter("7"))).toEqual({ kind: "not_now", when: "live" });
  expect(writes).toEqual([]);
  twitchSays.startedAt = "2026-12-31T22:00:00Z";
  clock += 60_000;
  expect((await use(live, chatter("7"))).kind).toBe("answer");
});

test("what somebody types never becomes a Twitch command", async () => {
  expect(await use(command({ answer: "{{ event.text }}" }), chatter("7"), { text: "/ban streamer" })).toEqual(said("ban streamer"));
});

test("!commands lists what everybody can use on that platform", async () => {
  const list = command({ builtin: "commands", answer: null, cooldown: { globalSeconds: 0, userSeconds: 0 } });
  const all = [
    command({ names: ["a", "alias"] }),
    command({ names: ["twitch"], onDiscord: false }),
    command({ names: ["off"], enabled: false }),
    command({ names: ["mods"], twitchWho: { roles: ["moderator"] } }),
  ];
  expect(await use(list, chatter("7"), { all })).toEqual(said("You can use: !a !twitch"));
  expect(await use(list, member(), { all })).toEqual(said("You can use: !a !mods"));
});

test("the default commands that do something", async () => {
  const mod = chatter("7", ["moderator"]);
  const does = (builtin: Command["builtin"], text: string) =>
    use(command({ builtin, answer: null, twitchWho: { roles: ["moderator"] }, cooldown: { globalSeconds: 0, userSeconds: 0 } }), mod, { text });
  expect(await does("settitle", "New title")).toEqual(said("The title is now: New title"));
  expect(await does("title", "")).toEqual(said("New title"));
  expect(await does("settitle", "x".repeat(141))).toEqual(said("A title can have 140 characters. This one has 141."));
  expect(await does("setgame", "just chat")).toEqual(said("The game is now Just Chatting."));
  expect(await does("setgame", "nothing")).toEqual(said("Twitch doesn't know that game."));
  expect(await does("cmd", "add !x y")).toEqual(said("edited: add !x y"));
});

const WORKFLOW = "00000000-0000-4000-8000-000000000001";

test("one that starts a workflow says which, and with whose Twitch account", async () => {
  const cooldown = { globalSeconds: 0, userSeconds: 0 };
  const hype = command({ startsWorkflow: true, workflowId: WORKFLOW, answer: null, cooldown });
  const user = { id: "7", login: "name7", name: "Name7" };
  expect(await use(hype, chatter("7"))).toEqual({ kind: "answer", text: "", start: { workflowId: WORKFLOW, user, cooldown: { ...cooldown, commandId: hype.id } } });
  expect(await use(hype, member("7"))).toEqual({ kind: "answer", text: "", start: { workflowId: WORKFLOW, user, cooldown: { ...cooldown, commandId: hype.id } } });
  // Not connected is fine: the workflow runs without it.
  expect(await use(hype, member())).toEqual({ kind: "answer", text: "", start: { workflowId: WORKFLOW, user: null, cooldown: { ...cooldown, commandId: hype.id } } });
  const both = command({ startsWorkflow: true, workflowId: WORKFLOW, answer: "Go {{ event.name }}", cooldown });
  expect(await use(both, member())).toMatchObject({ text: "Go Member", start: { workflowId: WORKFLOW } });
  const mods = command({ startsWorkflow: true, workflowId: WORKFLOW, answer: null, twitchWho: { roles: ["moderator"] } });
  expect(await use(mods, chatter("7"))).toEqual({ kind: "not_allowed" });
});
