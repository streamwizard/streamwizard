import { describe, expect, test } from "bun:test";
import { twitchRaid } from "./catalog/twitch";
import { definitionWithTrigger, insertStep, renameStep } from "./definition/edit";
import type { NeutralEvent } from "./events/types";
import { previewTryIt, typedPeople, withTwitchUser } from "./try-it-preview";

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
