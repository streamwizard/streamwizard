import { expect, test } from "bun:test";
import { CommandSchema, defaultCommand } from "@repo/commands/schema";
import { exampleOf, offeredValues, whoText } from "./describe";
import { fromDraft, newDraft, toDraft, worksAsIs } from "./draft";

const command = (patch: object = {}) => CommandSchema.parse({ names: ["hi"], answer: "Hi", ...patch });

test("what is typed becomes a command: names without !, and nobody ticked is only the streamer", () => {
  const draft = { ...newDraft(), name: "!Socials", otherNames: "!links,  insta", answer: " Find me here " };
  const { command: made } = fromDraft({ ...draft, twitchWho: { ...draft.twitchWho, roles: [] } });
  expect(made).toMatchObject({ names: ["socials", "links", "insta"], answer: "Find me here", twitchWho: { roles: ["broadcaster"] }, enabled: true });
});

test("a problem shows at its own field", () => {
  expect(Object.keys(fromDraft(newDraft()).errors ?? {})).toEqual(["name", "answer"]);
  const wrong = { ...newDraft(), name: "hi", otherNames: "two words!", answer: "/ban me", onTwitch: false, onDiscord: false };
  expect(Object.keys(fromDraft(wrong).errors ?? {}).sort()).toEqual(["answer", "otherNames", "platforms"]);
  expect(fromDraft({ ...newDraft(), name: "hi", otherNames: "hi", answer: "Hi" }).errors).toEqual({ otherNames: "You have the same name twice." });
});

test("a default command keeps saying what it says, until its text changes", () => {
  const draft = toDraft(defaultCommand("uptime"));
  expect(draft.answer).toContain("event.uptime");
  expect(fromDraft(draft).command?.answer).toBeNull();
  expect(fromDraft({ ...draft, answer: "Up {{ event.uptime }}" }).command?.answer).toBe("Up {{ event.uptime }}");
  expect(fromDraft(toDraft(defaultCommand("cmd"))).command).toMatchObject({ builtin: "cmd", answer: null });
  expect(worksAsIs(defaultCommand("uptime"))).toBe(true);
  expect(worksAsIs(defaultCommand("socials"))).toBe(false);
});

test("who can use it, once when it is the same on both", () => {
  expect(whoText(command(), true)).toBe("Everyone");
  expect(whoText(defaultCommand("settitle"), true)).toBe("Moderators");
  const mixed = command({ twitchWho: { roles: ["subscriber", "vip"] }, discordWho: { everyone: false, roleIds: ["1", "2"], twitchRoles: ["subscriber"] } });
  expect(whoText(mixed, true)).toBe("Twitch: Subscribers, VIPs. Discord: Subscribers, 2 Discord roles");
  expect(whoText(mixed, false)).toBe("Subscribers, VIPs");
  expect(whoText({ ...mixed, onTwitch: false }, true)).toBe("Subscribers, 2 Discord roles");
  expect(whoText(command({ twitchWho: { roles: ["broadcaster"] }, discordWho: { everyone: false } }), true)).toBe("Only you");
});

test("the example fills in every value there is", () => {
  const values = { channel: [{ key: "deaths", type: "number" as const }], viewer: [{ key: "points", label: "Points", type: "number" as const }] };
  for (const id of ["so", "clip", "commands", null] as const) {
    for (const { path } of offeredValues(id, values)) expect([path, exampleOf(`{{ ${path} }}`, id)]).not.toEqual([path, ""]);
  }
  expect(exampleOf("{{ event.name }} died {{ state.deaths }} times", null)).toBe("Alex died 12 times");
});
