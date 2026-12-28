import { expect, test } from "bun:test";
import { CommandSchema, defaultCommand } from "@repo/commands/schema";
import { aliasesText, cooldownText, countsText, exampleOf, offeredValues, peopleText, secondsText, whoText } from "./describe";
import { permissionsFor, roleNames, unseenIn } from "./permissions";
import { addAlias, answerWithCount, fromDraft, NEW_WORKFLOW, newDraft, toDraft, worksAsIs } from "./draft";

const command = (patch: object = {}) => CommandSchema.parse({ names: ["hi"], answer: "Hi", ...patch });

test("what is typed becomes a command: names without !, and nobody ticked is only the streamer", () => {
  const draft = { ...newDraft(), name: "!Socials", aliases: ["links"], newAlias: "!Insta", answer: " Find me here " };
  const { command: made } = fromDraft({ ...draft, twitchWho: { ...draft.twitchWho, roles: [] } });
  expect(made).toMatchObject({ names: ["socials", "links", "insta"], answer: "Find me here", twitchWho: { roles: ["broadcaster"] }, enabled: true });
});

test("a problem shows at its own field", () => {
  expect(Object.keys(fromDraft(newDraft()).errors ?? {})).toEqual(["name", "answer"]);
  const wrong = { ...newDraft(), name: "hi", newAlias: "words!", answer: "/ban me", onTwitch: false, onDiscord: false };
  expect(Object.keys(fromDraft(wrong).errors ?? {}).sort()).toEqual(["aliases", "answer", "platforms"]);
  expect(fromDraft({ ...newDraft(), name: "hi", newAlias: "hi", answer: "Hi" }).errors).toEqual({ aliases: "You have the same name twice." });
});

test("aliases are added one by one, and a wrong one stays in the box", () => {
  const draft = { ...newDraft(), name: "death", aliases: ["deaths"] };
  expect(addAlias({ ...draft, newAlias: " !Died " }).draft).toMatchObject({ aliases: ["deaths", "died"], newAlias: "" });
  expect(addAlias({ ...draft, newAlias: "!died, rip" }).draft?.aliases).toEqual(["deaths", "died", "rip"]);
  for (const newAlias of ["death", "Deaths"]) expect(addAlias({ ...draft, newAlias }).error).toBe("You have the same name twice.");
  expect(addAlias({ ...draft, newAlias: "no!" }).error).toContain("one word");
  expect(addAlias({ ...draft, aliases: Array.from({ length: 9 }, (_, i) => `a${i}`), newAlias: "more" }).error).toBe("A command can have 9 aliases.");
  // The name isn't there yet: that is a problem of its own box.
  expect(addAlias({ ...draft, name: "", newAlias: "died" }).error).toBeNull();
});

test("one that starts a workflow needs the workflow, not the words", () => {
  const draft = { ...newDraft(), name: "hype", startsWorkflow: true };
  expect(fromDraft(draft).errors).toEqual({ workflowId: "Pick the workflow it starts." });
  expect(fromDraft({ ...draft, workflowId: NEW_WORKFLOW }).command).toMatchObject({ answer: null, startsWorkflow: true, workflowId: NEW_WORKFLOW });
  expect(fromDraft({ ...draft, workflowId: NEW_WORKFLOW, answer: "Go!" }).command?.answer).toBeNull();
  // On when the workflow is, so never saved as off.
  expect(fromDraft({ ...draft, workflowId: NEW_WORKFLOW, enabled: false }).command?.enabled).toBe(true);
  // Switched back to an answer.
  expect(fromDraft({ ...draft, workflowId: NEW_WORKFLOW, answer: "Hi", startsWorkflow: false }).command).toMatchObject({ workflowId: null, answer: "Hi" });
  const saved = command({ answer: null, startsWorkflow: true, workflowId: NEW_WORKFLOW });
  expect(toDraft(saved, { name: "Hype", state: "off" }).workflowId).toBe(NEW_WORKFLOW);
  expect(toDraft(saved, { name: "Hype", state: "other_trigger" }).workflowId).toBeNull();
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
  for (const id of ["commands", null] as const) {
    for (const { path } of offeredValues(id, values)) expect([path, exampleOf(`{{ ${path} }}`, id)]).not.toEqual([path, ""]);
  }
  expect(exampleOf("{{ event.name }} died {{ state.deaths }} times", null)).toBe("Alex died 12 times");
});

test("each option says in a few words how it is set", () => {
  const { counts, cooldown, twitchWho } = command();
  const values = { channel: [], viewer: [{ key: "points", label: "Coins", type: "number" as const }] };
  expect([countsText(counts, values), cooldownText(cooldown), aliasesText([]), peopleText(twitchWho)]).toEqual(["Nothing", "5 seconds", "None", "Nobody"]);
  expect(countsText({ scope: "channel", key: "death_count", by: 1 }, values)).toBe("Death count +1");
  expect(countsText({ scope: "viewer", key: "points", by: -5 }, values)).toBe("Coins -5");
  expect(cooldownText({ globalSeconds: 1, userSeconds: 30 })).toBe("1 second, 30 seconds per viewer");
  expect(cooldownText({ globalSeconds: 0, userSeconds: 0 })).toBe("None");
  expect([secondsText(60), secondsText(90), secondsText(300), secondsText(7200)]).toEqual(["1 minute", "90 seconds", "5 minutes", "2 hours"]);
  expect(aliasesText(["links", "insta"])).toBe("!links, !insta");
  expect(peopleText({ ...twitchWho, allowUsers: [{ id: "1", login: "a" }], blockUsers: [{ id: "2", login: "b" }] })).toBe("1 allowed, 1 blocked");
});

test("the number it counts goes at the end of the answer, once", () => {
  const draft = { ...newDraft(), answer: "Deaths: ", counts: { scope: "channel" as const, key: "deaths", by: 1 } };
  expect(answerWithCount({ ...draft, counts: null })).toBeNull();
  expect(answerWithCount({ ...draft, startsWorkflow: true })).toBeNull();
  expect(answerWithCount(draft)).toBe("Deaths: {{ state.deaths }}");
  expect(answerWithCount({ ...draft, answer: "" })).toBe("{{ state.deaths }}");
  expect(answerWithCount({ ...draft, answer: "{{state.deaths}} deaths" })).toBeNull();
  expect(answerWithCount({ ...draft, counts: { scope: "viewer", key: "points", by: 1 } })).toBe("Deaths: {{ viewer.points }}");
});

test("which roles the streamer still has to allow us to see", () => {
  const { twitchWho, discordWho, ...rest } = command();
  const some = { ...rest, twitchWho: { ...twitchWho, roles: ["vip" as const] }, discordWho: { ...discordWho, everyone: false, twitchRoles: ["editor" as const, "moderator" as const, "follower" as const] } };
  const none = { granted: null, hasDiscord: true };
  expect(unseenIn(some, none)).toEqual(["moderator", "editor"]);
  expect(roleNames(unseenIn(some, none))).toBe("moderators and editors");
  expect(permissionsFor(unseenIn(some, none))).toEqual(["alert_mods", "role_editors"]);
  // The permission of the "add or remove a mod" step shows them too.
  expect(unseenIn(some, { granted: ["channel:manage:moderators", "channel:read:editors"], hasDiscord: true })).toEqual([]);
  // In chat a VIP has a badge.
  expect(unseenIn(some, { granted: null, hasDiscord: false })).toEqual([]);
  expect(unseenIn({ ...some, onDiscord: false }, none)).toEqual([]);
});
