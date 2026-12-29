import { expect, test } from "bun:test";
import { commandUsed as trigger } from "../catalog/command";
import { tryItEvent } from "../messages";
import { eventJobId } from "../queues";
import { commandUsed } from "./command";
import { describeEvent } from "./describe";
import { eventActor, eventChatMessage, eventMember, eventPerson } from "./person";
import { COMMAND_TEXT_MAX } from "./envelope";
import { eventProvider, NeutralEventSchema } from "./types";

const use = { workflowId: "w1", broadcasterId: "1000", useId: "abc", at: new Date("2027-01-01T20:00:00Z"), command: "hype", text: " let's go ", cooldown: { commandId: "c1", globalSeconds: 0, userSeconds: 0 } };
const user = { id: "7", login: "alex", name: "Alex" };
const place = { member: { id: "200000000000000002", name: "Mem" }, channel: { id: "300000000000000003", name: "general" }, server: { id: "100000000000000001", name: "Server" } };
const onTwitch = commandUsed({ ...use, platform: "twitch", user });
const inDiscord = commandUsed({ ...use, platform: "discord", user: null, ...place });

test("one event for both platforms, aimed at one workflow", () => {
  for (const event of [onTwitch, inDiscord]) {
    expect(NeutralEventSchema.parse(event)).toEqual(event);
    expect(event.data).toMatchObject({ workflowId: "w1", command: "hype", text: "let's go" });
    expect(eventProvider(event.type)).toBe("streamwizard");
  }
  expect([onTwitch, inDiscord].map(eventJobId)).toEqual(["evt_twitch_command-abc", "evt_discord_command-abc"]);
  expect([onTwitch, inDiscord].map(describeEvent)).toEqual(["Alex used !hype on Twitch: let's go", "Mem used !hype in Discord: let's go"]);
});

test("the text also comes in parts, for a command that takes more than one thing", () => {
  const parts = (text: string) => {
    const { firstWord, secondWord, afterSecondWord } = commandUsed({ ...use, text, platform: "twitch", user }).data;
    return [firstWord, secondWord, afterSecondWord];
  };
  expect(parts("  add  !rules   Be nice, please ")).toEqual(["add", "!rules", "Be nice, please"]);
  expect(parts("remove !rules")).toEqual(["remove", "!rules", ""]);
  expect(parts("")).toEqual(["", "", ""]);
  // An event from before these were there.
  const { firstWord: _, ...older } = onTwitch.data;
  expect(NeutralEventSchema.parse({ ...onTwitch, data: older }).data).toMatchObject({ firstWord: "" });
});

test("a Twitch account and a Discord member are never mixed", () => {
  expect([eventPerson(onTwitch), eventMember(onTwitch)]).toEqual([user, null]);
  expect([eventPerson(inDiscord), eventMember(inDiscord)]).toEqual([null, place.member]);
  expect([eventActor(onTwitch), eventActor(inDiscord)].map((actor) => actor?.id)).toEqual(["7", place.member.id]);
  expect(commandUsed({ ...use, platform: "discord", user, ...place }).data).toMatchObject({ user, name: "Mem" });
});

test("only the one on Twitch came with a chat message", () => {
  expect(eventChatMessage(onTwitch)).toEqual({ id: "abc", chatterId: "7" });
  expect(eventChatMessage(inDiscord)).toBeNull();
});

test("long names and texts are cut, so the event stays valid", () => {
  const long = commandUsed({ ...use, text: "y".repeat(5000), platform: "discord", user: null, ...place, member: { ...place.member, name: "x".repeat(300) } });
  expect(NeutralEventSchema.safeParse(long).success).toBe(true);
  expect(long.data.text).toHaveLength(COMMAND_TEXT_MAX);
});

test("Try it is the streamer using it on Twitch", () => {
  const event = tryItEvent(trigger.sample, {}, { id: "1000", login: "koala", name: "Koala" });
  expect(event.data).toMatchObject({ name: "Koala", user: { id: "1000" }, platform: "twitch" });
});
