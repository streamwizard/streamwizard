import { expect, test } from "bun:test";
import type { ChatCommandRow } from "@repo/supabase/queries/commands/chat-commands";
import { BUILTIN_IDS, builtinOf } from "./builtins";
import { findCommand, readCommand, workflowCommandName } from "./match";
import { answerOf, commandFromRow, CommandSchema, commandToRow, defaultCommand, needsLinkFor } from "./schema";
import { command } from "./test-support";
import { timeSince } from "./time";

const problem = (settings: object) => CommandSchema.safeParse({ names: ["hi"], answer: "Hi", ...settings }).error?.issues[0]?.message;

test("a name is what people type, without the ! or /", () => {
  expect(CommandSchema.parse({ names: ["!Socials", "/links"], answer: "x" }).names).toEqual(["socials", "links"]);
  expect(problem({ names: ["two words"] })).toContain("one word");
  expect(problem({ names: ["a", "!a"] })).toBe("You have the same name twice.");
});

test("an answer never becomes a Twitch command, and has only values the bot knows", () => {
  expect(problem({ answer: "/ban {{ event.text }}" })).toContain("can't start with /");
  expect(problem({ answer: " .ban me" })).toContain("can't start with /");
  expect(problem({ answer: "{{ event.nope }}" })).toContain("event.nope");
  expect(problem({ answer: "{{ event.commands }}" })).toContain("event.commands");
  expect(problem({ answer: "{{ event.commands }}", builtin: "commands" })).toBeUndefined();
  expect(problem({ answer: "{{ state.deaths }} {{ viewer.points }} {{ global.random_number }}" })).toBeUndefined();
});

test("it needs a platform and something to say", () => {
  expect(problem({ onTwitch: false, onDiscord: false })).toBe("Pick Twitch, Discord or both.");
  expect(problem({ answer: null })).toBe("Type what the bot says.");
  expect(problem({ answer: null, builtin: "socials" })).toBe("Type what the bot says.");
  expect(problem({ answer: null, builtin: "uptime" })).toBeUndefined();
  expect(problem({ builtin: "lurk" })).toBe("This one only works on Twitch.");
});

const WORKFLOW = "00000000-0000-4000-8000-000000000001";

test("one that starts a workflow has no words, and needs the workflow to be on", () => {
  const starts = { answer: null, startsWorkflow: true };
  expect(problem({ ...starts, workflowId: WORKFLOW })).toBeUndefined();
  expect(problem({ ...starts, workflowId: WORKFLOW, answer: "Hi" })).toContain("gives no answer");
  expect(problem({ ...starts, enabled: true })).toBe("Pick the workflow it starts.");
  expect(problem({ ...starts, enabled: false })).toBeUndefined();
  expect(problem({ ...starts, workflowId: WORKFLOW, builtin: "uptime" })).toContain("ready-made");
  expect(problem({ workflowId: WORKFLOW })).toBe("This command only gives an answer.");
});

test("it follows its workflow: off with it, and off when it is deleted", () => {
  const settings = command({ answer: null, startsWorkflow: true, workflowId: WORKFLOW });
  const row = { ...commandToRow(settings), id: settings.id, workflow: { name: "Hype", enabled: true, triggerType: "command.used" } } as ChatCommandRow;
  const works = (patch: Partial<ChatCommandRow>) => {
    const read = commandFromRow({ ...row, ...patch });
    expect(read?.enabled).toBe(read?.workflow?.state === "on");
    return [read?.workflow?.state, read && findCommand([read], "twitch", settings.names[0]!) !== null];
  };
  expect(works({})).toEqual(["on", true]);
  expect(works({ workflow: { name: "Hype", enabled: false, triggerType: "command.used" } })).toEqual(["off", false]);
  expect(works({ workflow: { name: "Hype", enabled: true, triggerType: "twitch.raid" } })).toEqual(["other_trigger", false]);
  expect(works({ workflow: null, workflow_id: null })).toEqual([undefined, false]);
  // It has no switch of its own.
  expect(works({ enabled: false })).toEqual(["on", true]);
});

test("every default command is valid as it is, off, and has its own name", () => {
  const names = BUILTIN_IDS.map((id) => {
    const settings = defaultCommand(id);
    const hasWords = answerOf(settings) !== "" || builtinOf(id)?.fixedAnswer;
    expect({ id, ok: CommandSchema.safeParse({ ...settings, answer: hasWords ? null : "x" }).success }).toEqual({ id, ok: true });
    // Its own words only use values it has.
    if (answerOf(settings)) expect({ id, ok: CommandSchema.safeParse({ ...settings, answer: answerOf(settings) }).success }).toEqual({ id, ok: true });
    expect(settings.enabled).toBe(false);
    return settings.names[0];
  });
  expect(new Set(names).size).toBe(names.length);
});

test("default commands start in Twitch chat, and only two also in Discord", () => {
  expect(BUILTIN_IDS.filter((id) => !defaultCommand(id).onTwitch)).toEqual([]);
  expect(BUILTIN_IDS.filter((id) => defaultCommand(id).onDiscord)).toEqual(["commands", "socials"]);
});

test("who has to connect Twitch follows from the values", () => {
  const needs = (settings: object) => needsLinkFor(command(settings));
  expect(needs({ answer: "{{ event.name }} {{ event.uptime }} {{ state.deaths }}" })).toEqual([]);
  expect(needs({ answer: "{{ event.follow_time }}" })).toEqual(["Follow time"]);
  expect(needs({ answer: "{{ viewer.points }}", counts: { scope: "viewer", key: "points", by: 1 } })).toEqual(["a saved value per viewer"]);
  expect(needs({ counts: { scope: "viewer", key: "points", by: 1 } })).toEqual(["a saved value per viewer"]);
  expect(needs({ counts: { scope: "channel", key: "deaths", by: 1 } })).toEqual([]);
  expect(needs({ answer: null, builtin: "followage" })).toEqual(["Follow time"]);
});

test("a row comes back the same, and one that doesn't fit does nothing", () => {
  const settings = command({ names: ["a", "b"], counts: { scope: "channel", key: "deaths", by: 2 }, activeWhen: "live" });
  const row = { ...commandToRow(settings), id: settings.id } as ChatCommandRow;
  expect(commandFromRow(row)).toEqual(settings);
  // As the migration leaves them: empty settings mean the usual ones.
  expect(commandFromRow({ ...row, twitch_who: {}, discord_who: {}, cooldown: {} })?.cooldown.globalSeconds).toBe(5);
  expect(commandFromRow({ ...row, twitch_who: { roles: ["somebody"] } })).toBeNull();
});

test("finding a command", () => {
  const socials = command({ names: ["socials", "links"], onDiscord: false });
  expect(readCommand("!Links  please now")).toEqual({ name: "links", text: "please now" });
  expect(readCommand("hello !links")).toBeNull();
  expect(readCommand("!!")).toBeNull();
  expect(findCommand([socials], "twitch", "links")).toBe(socials);
  expect(findCommand([socials], "discord", "links")).toBeNull();
  expect(findCommand([{ ...socials, enabled: false }], "twitch", "links")).toBeNull();
  expect(workflowCommandName({ triggerType: "twitch.chat_message", config: { command: "!Hype" } })).toBe("hype");
  expect(workflowCommandName({ triggerType: "twitch.chat_message", config: {} })).toBeNull();
  expect(workflowCommandName({ triggerType: "discord.command_used", config: { commandName: "vote" } })).toBe("vote");
});

test("time in words", () => {
  const now = Date.parse("2027-01-01T00:00:00Z");
  const ago = (minutes: number) => timeSince(new Date(now - minutes * 60_000), now);
  expect(ago(0.5)).toBe("less than a minute");
  expect(ago(61)).toBe("1 hour, 1 minute");
  expect(ago(24 * 60)).toBe("1 day");
  expect(ago(365 * 24 * 60 + 5)).toBe("1 year");
  expect(ago((365 + 95) * 24 * 60)).toBe("1 year, 3 months");
});
