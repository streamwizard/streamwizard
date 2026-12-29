import { describe, expect, test } from "bun:test";
import { discordLookupMember } from "../catalog/discord-members";
import type { WorkflowNode } from "./schema";
import { validateDefinition } from "./validate";
import { listVariables, variablesBefore } from "./variables";

const ID = "123456789012345678";
const PRODUCTS = ["discord_bot"];

/** A trigger with steps after each other. */
function line(trigger: Omit<WorkflowNode, "id">, ...steps: WorkflowNode[]) {
  const nodes = [{ id: "t", ...trigger }, ...steps];
  return { schemaVersion: 1 as const, nodes, edges: nodes.slice(1).map((node, i) => ({ from: nodes[i]?.id ?? "", to: node.id, kind: "next" as const })) };
}

const problems = (def: ReturnType<typeof line>, products: string[] = PRODUCTS) =>
  validateDefinition(def, { maxSteps: 20, products }).issues.map(({ code, field, nodeId }) => [nodeId, code, field]);
const messages = (def: ReturnType<typeof line>, products: string[] = PRODUCTS) => validateDefinition(def, { maxSteps: 20, products }).issues.map((issue) => issue.message);

const COMMAND = { type: "discord.command_used", config: { commandName: "vote", description: "Vote" } };
const RAID = { type: "twitch.raid", config: {} };
const button = (name: string, label = "Join") => ({ id: name, label, name, style: "primary" });
const send = (id: string, config: Record<string, unknown> = {}): WorkflowNode => ({ id, type: "discord.send_message", config: { channelId: ID, text: "Hi", ...config } });
const role = (config: Record<string, unknown>): WorkflowNode => ({ id: "r", type: "discord.give_role", config: { roleId: ID, ...config } });

describe("which value goes in which Discord setting", () => {
  test("a member, the channel, an earlier message and a new thread fit their own settings", () => {
    const def = line(
      COMMAND,
      send("m", { channelId: "{{ event.channel.id }}", ping: "{{ event.member.id }}" }),
      { id: "th", type: "discord.create_thread", config: { under: "message", messageId: "{{ steps.m.messageId }}", name: "Talk" } },
      send("n", { channelId: "{{ steps.th.threadId }}" }),
      { id: "e", type: "discord.edit_message", config: { messageId: "{{ steps.m.messageId }}", text: "Closed" } },
      role({ memberId: "{{ event.member.id }}" }),
    );
    expect(problems(def)).toEqual([]);
  });

  test("only a Discord poll can be ended, and a poll can't be changed, but it can be deleted or get a thread", () => {
    const poll: WorkflowNode = { id: "p", type: "discord.create_poll", config: { channelId: ID, question: "Which game?", answers: [{ text: "Hades" }, { text: "Celeste" }] } };
    const end = (messageId: string): WorkflowNode => ({ id: "x", type: "discord.end_poll", config: { messageId } });
    const mine = "{{ steps.p.messageId }}";
    const thread = { id: "th", type: "discord.create_thread", config: { under: "message", messageId: mine, name: "Talk" } };
    expect(problems(line(COMMAND, poll, thread, end(mine), { id: "d", type: "discord.delete_message", config: { messageId: mine } }))).toEqual([]);
    expect(problems(line(COMMAND, send("p"), end(mine)))).toEqual([["x", "wrong_value", "messageId"]]);
    expect(problems(line(COMMAND, poll, { id: "e", type: "discord.edit_message", config: { messageId: mine, text: "Closed" } }))).toEqual([["e", "wrong_value", "messageId"]]);
    expect(messages(line(COMMAND, { id: "x", type: "discord.end_poll", config: {} }))).toEqual(['"End the Discord poll now": Pick something for "Poll".']);
  });

  test("a forum post gives a message to change and a thread to post in", () => {
    const def = line(
      RAID,
      { id: "p", type: "discord.create_forum_post", config: { channelId: ID, title: "Raid", text: "Hi", buttons: [button("join")] } },
      send("m", { channelId: "{{ steps.p.threadId }}" }),
      { id: "e", type: "discord.edit_message", config: { messageId: "{{ steps.p.messageId }}", text: "Closed" } },
      { id: "d", type: "discord.delete_message", config: { messageId: "{{ steps.p.messageId }}" } },
    );
    expect(problems(def)).toEqual([]);
    expect(problems(line(RAID, { id: "p", type: "discord.create_forum_post", config: { title: "Raid", text: "Hi" } }))).toEqual([["p", "invalid_config", "channelId"]]);
  });

  test("a Discord member is no Twitch viewer, and the other way round", () => {
    expect(problems(line(COMMAND, { id: "s", type: "twitch.shoutout", config: { userId: "{{ event.member.id }}" } }))).toEqual([["s", "wrong_value", "userId"]]);
    expect(problems(line(COMMAND, role({ personFrom: "twitch", userId: "{{ event.member.id }}" })))).toEqual([["r", "wrong_value", "userId"]]);
    expect(problems(line(RAID, role({ memberId: "{{ event.from.id }}" })))).toEqual([["r", "wrong_value", "memberId"]]);
    expect(problems(line(RAID, send("m", { ping: "{{ event.from.id }}" })))).toEqual([["m", "wrong_value", "ping"]]);
  });

  test("a role for somebody who just left can't work, for somebody else it can", () => {
    const left = { type: "discord.member_left", config: {} };
    expect(problems(line(left, role({ memberId: "{{ event.member.id }}" })))).toEqual([["r", "wrong_value", "memberId"]]);
    expect(problems(line(left, role({ memberId: ID })))).toEqual([]);
    expect(problems(line(left, send("m", { text: "Bye {{ event.member.name }}" })))).toEqual([]);
    expect(problems(line({ type: "discord.server_boosted", config: {} }, role({ memberId: "{{ event.member.id }}" })))).toEqual([]);
  });

  test("a lookup gives the account on the other platform, which then fits", () => {
    const toTwitch = line(COMMAND, { id: "l", type: "discord.lookup_twitch", config: { memberId: "{{ event.member.id }}" } }, { id: "s", type: "twitch.shoutout", config: { userId: "{{ steps.l.id }}" } });
    // From before a Discord member could be picked too: it still asks for the Twitch viewer.
    expect(discordLookupMember.config.parse({ userId: "{{ event.from.id }}" })).toMatchObject({ personFrom: "twitch" });
    expect(discordLookupMember.config.safeParse({ personFrom: "discord", userId: "1" }).success).toBe(false);
    const toDiscord = line(RAID, { id: "l", type: "discord.lookup_member", config: { userId: "{{ event.from.id }}" } }, role({ memberId: "{{ steps.l.id }}" }));
    expect(problems(toTwitch)).toEqual([]);
    expect(problems(toDiscord)).toEqual([]);
  });

  test("a channel or message setting takes no other id, not even another Discord one", () => {
    expect(problems(line(COMMAND, send("m", { channelId: "{{ event.member.id }}" })))).toEqual([["m", "wrong_value", "channelId"]]);
    // The webhook's message isn't the bot's, so the bot can't change it.
    const webhook: WorkflowNode = { id: "w", type: "discord.webhook_post", config: { webhookUrl: `https://discord.com/api/webhooks/${ID}/${"a".repeat(68)}`, message: "Hi" } };
    expect(problems(line(RAID, webhook, { id: "d", type: "discord.delete_message", config: { messageId: "{{ steps.w.messageId }}" } }))).toEqual([["d", "wrong_value", "messageId"]]);
  });

  test("values in a button's text and a channel are looked up like any other", () => {
    expect(problems(line(COMMAND, send("m", { buttons: [button("join", "Join {{ event.nope }}")] })))).toEqual([["m", "unknown_variable", undefined]]);
    expect(problems(line(COMMAND, send("m", { channelId: "{{ steps.later.threadId }}" })))).toEqual([["m", "unknown_variable", undefined]]);
  });

  test("what a hidden setting still holds doesn't stop a save", () => {
    expect(problems(line(RAID, role({ personFrom: "twitch", userId: "{{ event.from.id }}", memberId: "{{ event.member.id }}" })))).toEqual([]);
  });
});

describe("a Discord setting that isn't filled in", () => {
  test("says what to pick or write", () => {
    expect(messages(line(COMMAND, send("m", { channelId: "" })))).toEqual(['"Send a Discord message": Pick something for "Channel".']);
    expect(messages(line(COMMAND, role({ personFrom: "discord" })))).toEqual(['"Give a Discord role": Pick something for "Who".']);
    expect(messages(line(COMMAND, role({ personFrom: "twitch" })))).toEqual(['"Give a Discord role": Pick something for "Who".']);
    expect(messages(line(COMMAND, { id: "x", type: "discord.create_thread", config: { under: "message", name: "Talk" } }))).toEqual(['"Start a Discord thread": Pick something for "Message".']);
    expect(messages(line({ type: "discord.role_gained", config: { roleId: "" } }, send("m")))).toEqual(['"Someone gets a role": Pick something for "Role".']);
    expect(messages(line({ type: "discord.command_used", config: { commandName: "", description: "Vote" } }, send("m")))).toEqual(['"Someone uses a slash command": Fill in "Command".']);
    expect(messages(line(COMMAND, send("m", { text: "" })))).toEqual(['"Send a Discord message": Write a message or fill in the embed.']);
    expect(messages(line(COMMAND, send("m", { buttons: [{ ...button("join"), name: "" }] })))).toEqual(['"Send a Discord message": Give every button a name.']);
  });
});

describe("waiting for a button", () => {
  const wait = (config: Record<string, unknown> = {}): WorkflowNode => ({ id: "w", type: "flow.wait_for", config: { event: "discord.button_clicked", button: "join", ...config } });
  /** "Wait for something" needs a step on both its ways. */
  const ended = (def: ReturnType<typeof line>) => ({
    ...def,
    nodes: [...def.nodes, { id: "y", type: "flow.end", config: {} }, { id: "n", type: "flow.end", config: {} }],
    edges: [...def.edges, { from: "w", to: "y", kind: "yes" as const }, { from: "w", to: "n", kind: "no" as const }],
  });
  const of = (def: ReturnType<typeof line>, products?: string[]) => problems(ended(def) as ReturnType<typeof line>, products);

  test("needs a message before it with that button", () => {
    const sent = send("m", { buttons: [button("Join")] });
    expect(of(line(COMMAND, sent, wait()))).toEqual([]);
    expect(of(line(COMMAND, sent, wait({ button: "" })))).toEqual([]);
    expect(of(line(COMMAND, sent, wait({ button: "leave" })))).toEqual([["w", "wrong_value", "button"]]);
    expect(of(line(COMMAND, send("m"), wait({ button: "" })))).toEqual([["w", "wrong_value", "button"]]);
    expect(of(line(COMMAND, wait()))).toEqual([["w", "wrong_value", "button"]]);
  });

  test("a message that is only sent after the wait doesn't count", () => {
    const def = ended(line(COMMAND, wait()));
    const later = { ...def, nodes: def.nodes.map((node) => (node.id === "y" ? send("y", { buttons: [button("join")] }) : node)) };
    expect(problems(later as ReturnType<typeof line>)).toEqual([["w", "wrong_value", "button"]]);
  });

  // The engine finds them on the other platform through the account they linked.
  test("the same person can be someone from the other platform", () => {
    const sent = send("m", { buttons: [button("join")] });
    expect(of(line(COMMAND, sent, wait({ who: "same" })))).toEqual([]);
    expect(of(line(RAID, sent, wait({ who: "same" })))).toEqual([]);
    expect(of(line(COMMAND, wait({ event: "stream.follow", who: "same" })))).toEqual([]);
  });

  test("is part of the Discord bot, waiting for a follow isn't", () => {
    expect(of(line(RAID, wait({ event: "stream.follow" })), [])).toEqual([]);
    expect(of(line(RAID, wait({ button: "" })), [])).toContainEqual(["w", "step_not_allowed", undefined]);
  });

  test("gives a Discord member after a button and a Twitch viewer after anything else", () => {
    const idOf = (event: string) => listVariables(line(COMMAND, wait({ event }))).filter((v) => v.path === "steps.w.id");
    expect(idOf("discord.button_clicked").map((v) => [v.person, v.discordPerson])).toEqual([[undefined, "Person who pressed it"]]);
    expect(idOf("stream.follow").map((v) => [v.person, v.discordPerson])).toEqual([["Person who did it", undefined]]);
  });
});

test("without the bot every Discord step says it's invite only, except the webhook one", () => {
  expect(messages(line(RAID, send("m")), [])).toEqual(['"Send a Discord message": This step comes with the Discord bot (invite only).']);
  const webhook: WorkflowNode = { id: "w", type: "discord.webhook_post", config: { webhookUrl: `https://discord.com/api/webhooks/${ID}/${"a".repeat(68)}`, message: "Hi" } };
  expect(messages(line(RAID, webhook), [])).toEqual([]);
});

test("whether they linked their accounts is only known for someone from Twitch", () => {
  const values = (personFrom: string) => variablesBefore(line(RAID, role({ personFrom }), send("m")), "m").map((v) => v.path);
  expect(values("twitch")).toContain("steps.r.linked");
  expect(values("discord")).not.toContain("steps.r.linked");
});
