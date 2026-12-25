import { describe, expect, test } from "bun:test";
import { discordAccountLinked, discordCommandUsed } from "./catalog/discord-triggers";
import { twitchRaid } from "./catalog/twitch";
import { definitionWithTrigger, insertStep, renameStep } from "./definition/edit";
import type { NeutralEvent } from "./events/types";
import { asksBeforeTest, previewTryIt, typedPeople, withTwitchUser } from "./try-it-preview";

const raid: NeutralEvent = { ...twitchRaid.sample, type: "stream.raid", data: { from: { id: "111", login: "streamwizardbot", name: "StreamwizardBot" }, viewers: 42 } };

function workflow() {
  let def = definitionWithTrigger("twitch.raid");
  const chat = insertStep(def, { from: "trigger", kind: "next" }, "twitch.send_chat", { message: "Welcome {{ event.from.name }}!", sendAs: "bot" });
  def = chat.definition;
  const wait = insertStep(def, { from: chat.nodeId, kind: "next" }, "flow.wait", { seconds: 5 });
  def = wait.definition;
  const so = insertStep(def, { from: wait.nodeId, kind: "next" }, "twitch.shoutout", { userId: "{{ event.from.id }}" });
  return { def: so.definition, chatId: chat.nodeId };
}

describe("previewTryIt", () => {
  test("lists the real actions in order with their text filled in, chat tagged [test], waits left out", () => {
    const { def } = workflow();
    const actions = previewTryIt(def, twitchRaid, raid);
    expect(actions.map((a) => a.step)).toEqual(["Send chat message", "Give a shoutout"]);
    expect(actions[0]?.details).toContainEqual({ label: "Message", value: "[test] Welcome StreamwizardBot!" });
    expect(actions[1]?.details).toEqual([{ label: "Who", value: "StreamwizardBot" }]);
  });

  test("follows the branch this event takes and uses the step's own name", () => {
    let def = definitionWithTrigger("twitch.raid");
    const check = insertStep(def, { from: "trigger", kind: "next" }, "flow.condition", {
      when: { all: [{ field: "event.viewers", op: "gte", value: 100 }] },
    });
    def = check.definition;
    const big = insertStep(def, { from: check.nodeId, kind: "yes" }, "twitch.marker", {});
    def = insertStep(big.definition, { from: check.nodeId, kind: "no" }, "twitch.send_chat", { message: "Small raid", sendAs: "bot" }).definition;
    const small = def.edges.find((e) => e.from === check.nodeId && e.kind === "no")?.to ?? "";
    def = renameStep(def, small, "Thank small raid");
    expect(previewTryIt(def, twitchRaid, raid).map((a) => a.step)).toEqual(["Thank small raid"]);
  });

  test("a value from an earlier step says it's filled in when it runs", () => {
    let def = definitionWithTrigger("twitch.raid");
    const chat = insertStep(def, { from: "trigger", kind: "next" }, "twitch.send_chat", { message: "hi", sendAs: "bot" });
    def = insertStep(chat.definition, { from: chat.nodeId, kind: "next" }, "twitch.send_chat", {
      message: `id {{ steps.${chat.nodeId}.messageId }}`,
      sendAs: "bot",
    }).definition;
    expect(previewTryIt(def, twitchRaid, raid)[1]?.details[0]?.value).toBe("(filled in when it runs)");
  });
});

describe("ways that aren't known before the run", () => {
  const START = { from: "trigger", kind: "next" } as const;
  const say = (message: string) => ({ message, sendAs: "bot" });

  test("a check on an earlier step's value shows both sides, one on the event only its own", () => {
    const look = insertStep(definitionWithTrigger("twitch.raid"), START, "twitch.stream_now", {});
    const check = insertStep(look.definition, { from: look.nodeId, kind: "next" }, "flow.condition", {
      when: { all: [{ field: `steps.${look.nodeId}.viewers`, op: "gte", value: 100 }] },
    });
    const yes = insertStep(check.definition, { from: check.nodeId, kind: "yes" }, "twitch.send_chat", say("Busy"));
    const def = insertStep(yes.definition, { from: check.nodeId, kind: "no" }, "twitch.run_ad", { seconds: "60" }).definition;
    const actions = previewTryIt(def, twitchRaid, raid);
    expect(actions.map((a) => [a.step, a.when])).toEqual([
      ["Look up my stream", []],
      ["Send chat message", ["Only if: Yes"]],
      ["Run an ad", ["Only if: No"]],
    ]);
    // The ad may run, so the test asks.
    expect(asksBeforeTest(actions)).toBe(true);
  });

  test("a random split and Wait for something show every way", () => {
    const split = insertStep(definitionWithTrigger("twitch.raid"), START, "flow.random_split");
    const [first, second] = split.definition.edges.filter((e) => e.from === split.nodeId);
    let def = insertStep(split.definition, { from: split.nodeId, kind: first?.kind ?? "next" }, "twitch.send_chat", say("One")).definition;
    const wait = insertStep(def, { from: split.nodeId, kind: second?.kind ?? "next" }, "flow.wait_for");
    def = insertStep(wait.definition, { from: wait.nodeId, kind: "yes" }, "twitch.send_chat", say("In time")).definition;
    def = insertStep(def, { from: wait.nodeId, kind: "no" }, "twitch.send_chat", say("Too late")).definition;
    const actions = previewTryIt(def, twitchRaid, raid);
    expect(actions.map((a) => a.details[0]?.value)).toEqual(["[test] One", "[test] In time", "[test] Too late"]);
    expect(actions.map((a) => a.when.length)).toEqual([1, 2, 2]);
  });
});

describe("what really happens", () => {
  test("a step a test leaves out says so and doesn't make it ask; a timeout does", () => {
    const { def, chatId } = workflow();
    const actions = previewTryIt(def, twitchRaid, raid);
    expect(actions[1]).toMatchObject({ step: "Give a shoutout", skipped: "Shoutouts are skipped in a test run." });
    expect(asksBeforeTest(actions)).toBe(false);
    const timeout = insertStep(def, { from: chatId, kind: "next" }, "twitch.timeout", { userId: "{{ event.from.id }}", seconds: 60 }).definition;
    expect(asksBeforeTest(previewTryIt(timeout, twitchRaid, raid))).toBe(true);
  });

  test("an unfinished step is listed as where the run stops", () => {
    const { def } = workflow();
    const open = insertStep(def, { from: "trigger", kind: "next" }, "twitch.poll", {}).definition;
    expect(previewTryIt(open, twitchRaid, raid)).toMatchObject([{ step: "Start a poll", skipped: "This step isn't finished, so the run stops here." }]);
  });
});

test("a poll shows its question untagged and its choices in a row", () => {
  const def = insertStep(definitionWithTrigger("twitch.raid"), { from: "trigger", kind: "next" }, "twitch.poll", {
    title: "Welcome {{ event.from.name }}?",
    choices: ["Yes", "No"],
    seconds: 60,
  }).definition;
  expect(previewTryIt(def, twitchRaid, raid)[0]?.details).toEqual([
    { label: "Question", value: "Welcome StreamwizardBot?" },
    { label: "Choices", value: "Yes, No" },
    { label: "How long", value: "1 minute" },
  ]);
});

describe("typed people", () => {
  test("a typed name of someone with a Twitch id is looked up; blank names and plain text are not", () => {
    expect(typedPeople(twitchRaid, { "from.name": " StreamwizardBot ", viewers: 3 })).toEqual([{ prefix: "from", name: "StreamwizardBot" }]);
    expect(typedPeople(twitchRaid, { "from.name": "  " })).toEqual([]);
  });

  test("the real account replaces the id, username and name", () => {
    const event = withTwitchUser(twitchRaid.sample, "from", { id: "999", login: "streamwizardbot", name: "StreamwizardBot" });
    expect(event.data).toMatchObject({ from: { id: "999", login: "streamwizardbot", name: "StreamwizardBot" } });
    expect(twitchRaid.sample.data).toMatchObject({ from: { id: "67890" } });
  });
});

test("a Discord webhook URL is never shown back in full", () => {
  const token = "t".repeat(68);
  const def = insertStep(definitionWithTrigger("twitch.raid"), { from: "trigger", kind: "next" }, "discord.webhook_post", {
    webhookUrl: `https://discord.com/api/webhooks/123456789012345678/${token}`,
    message: "Raid from {{ event.from.name }}",
    username: "",
  }).definition;
  const details = previewTryIt(def, twitchRaid, raid)[0]?.details ?? [];
  expect(details).toContainEqual({ label: "Webhook URL", value: "Discord webhook 1234…" });
  expect(details).toContainEqual({ label: "Message", value: "[test] Raid from StreamwizardBot" });
  expect(JSON.stringify(details)).not.toContain(token);
});

describe("a preview of Discord steps", () => {
  const ID = "123456789012345678";
  const START = { from: "trigger", kind: "next" } as const;
  const command: NeutralEvent = { ...discordCommandUsed.sample };

  test("names the member and the channel, and says a test pings nobody", () => {
    const send = insertStep(definitionWithTrigger("discord.command_used", { commandName: "vote", description: "Vote" }), START, "discord.send_message", {
      channelId: "{{ event.channel.id }}",
      text: "Hi {{ event.member.name }}",
      ping: "everyone",
      buttons: [{ id: "a", label: "Join {{ event.member.name }}", name: "join", style: "primary" }],
    });
    const role = insertStep(send.definition, { from: send.nodeId, kind: "next" }, "discord.give_role", { personFrom: "discord", memberId: "{{ event.member.id }}", roleId: ID });
    const [message, given] = previewTryIt(role.definition, discordCommandUsed, command);
    expect(message?.details).toEqual([
      { label: "Channel", value: "general" },
      { label: "Message", value: "[test] Hi SampleMember" },
      { label: "Buttons", value: "Join SampleMember" },
      { label: "Who gets a ping", value: "Nobody: a test doesn't ping" },
    ]);
    expect(given?.details).toContainEqual({ label: "Who", value: "SampleMember" });
    expect(given?.details).toContainEqual({ label: "Role", value: "A role in your Discord server" });
    // A role is something done to a person, a message isn't.
    expect([message?.asksFirst, given?.asksFirst]).toEqual([false, true]);
  });

  test("a forum post shows its title as a test posts it, and how many tags it gets", () => {
    const config = { channelId: ID, title: "{{ event.from.name }} raided", tagIds: [ID], text: "Say hi" };
    const { definition } = insertStep(definitionWithTrigger("twitch.raid"), START, "discord.create_forum_post", config);
    expect(previewTryIt(definition, twitchRaid, raid)[0]?.details).toEqual([
      { label: "Forum", value: "A forum in your Discord server" },
      { label: "Title", value: "[test] StreamwizardBot raided" },
      { label: "Tags", value: "1 tag of the forum" },
      { label: "Message", value: "[test] Say hi" },
    ]);
  });

  test("an account typed in is one of its own platform, and an event is left out of a test", () => {
    const role = insertStep(definitionWithTrigger("twitch.raid"), START, "discord.remove_role", { personFrom: "discord", memberId: ID, roleId: ID });
    const event = insertStep(role.definition, { from: role.nodeId, kind: "next" }, "discord.create_event", { name: "Stream", when: { days: [1], time: "20:00", timeZone: "UTC" } });
    const [taken, made] = previewTryIt(event.definition, twitchRaid, raid);
    expect(taken?.details).toContainEqual({ label: "Who", value: `Discord account ${ID}` });
    expect(made?.skipped).toBe("No event is made in your Discord server in a test run.");
  });

  test("a member's typed name isn't looked up on Twitch", () => {
    expect(typedPeople(discordCommandUsed, { "member.name": "somebody" })).toEqual([]);
    expect(typedPeople(discordAccountLinked, { "member.name": "somebody", "user.name": "viewer" })).toEqual([{ prefix: "user", name: "viewer" }]);
  });
});
