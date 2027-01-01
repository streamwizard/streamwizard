import { describe, expect, test } from "bun:test";
import { twitchChatMessage, twitchFollow, twitchGiftSub } from "../catalog/twitch";
import type { NeutralEvent } from "../events/types";
import { twitchStreamOnline } from "../catalog/twitch-stream";
import { isFieldShown } from "../catalog/types";
import { discordAccountLinked, discordButtonClicked, discordCommandUsed, discordMemberBirthday } from "../catalog/discord-triggers";
import { flowWaitFor } from "../catalog/flow";
import { flowSchedule } from "../catalog/schedule";
import { waitMatches, waitMatchFor, type WaitSettings, waitValues } from "./waits";

const chat = (text: string, id = "67890") =>
  ({ ...twitchChatMessage.sample, data: { ...twitchChatMessage.sample.data, text, user: { id, login: "v", name: "Viewer" } } }) as NeutralEvent;

describe("waits", () => {
  test("anyone, the same person, or a chat command", () => {
    expect(waitMatches({}, twitchFollow.sample)).toBe(true);
    expect(waitMatches({ personId: "67890" }, twitchFollow.sample)).toBe(true);
    expect(waitMatches({ personId: "1" }, twitchFollow.sample)).toBe(false);
    expect(waitMatches({ command: "!yes" }, chat("!YES please"))).toBe(true);
    expect(waitMatches({ command: "!yes" }, chat("no"))).toBe(false);
  });

  test("a command left from waiting for chat doesn't stop another event", () => {
    expect(waitMatches({ command: "!yes" }, twitchFollow.sample)).toBe(true);
    expect(waitMatches({ command: "!yes", personId: "1" }, twitchFollow.sample)).toBe(false);
  });

  test("an anonymous gifter is nobody in particular", () => {
    const anon = { ...twitchGiftSub.sample, data: { ...twitchGiftSub.sample.data, gifter: null } } as NeutralEvent;
    expect(waitMatches({ personId: "67890" }, anon)).toBe(false);
    expect(waitValues(anon)).toEqual({ name: "", id: "", text: "" });
  });

  test("gives who did it and what they wrote", () => {
    expect(waitValues(chat("!yes I'm in"))).toEqual({ name: "Viewer", id: "67890", text: "!yes I'm in" });
  });
});

describe("waiting to go live", () => {
  const live: WaitSettings = { event: "stream.online", who: "same", command: "!yes", button: "" };

  test("is about nobody, so what is left from another event doesn't matter", () => {
    const match = waitMatchFor(live, { startedBy: discordMemberBirthday.sample, definition: { nodes: [] }, outputs: {} });
    expect(match).toEqual({});
    expect(waitMatches(match!, twitchStreamOnline.sample)).toBe(true);
    expect(waitValues(twitchStreamOnline.sample)).toEqual({ name: "", id: "", text: "" });
  });

  test("has no person to pick, and no values of one", () => {
    const shown = (list: readonly { key: string }[]) => list.filter((item) => isFieldShown(item, live, flowWaitFor)).map(({ key }) => key);
    expect(shown(flowWaitFor.fields)).toEqual(["event", "seconds"]);
    expect(shown(flowWaitFor.outputs ?? [])).toEqual([]);
  });
});

describe("waiting for a button in Discord", () => {
  const button = (name: string) => ({ id: name, label: "Press", name, style: "primary" });
  const send = (id: string, ...buttons: string[]) => ({ id, type: "discord.send_message", config: { buttons: buttons.map(button) } });
  const press = (messageId: string, name = "join", memberId = discordButtonClicked.sample.type === "discord.button_clicked" ? discordButtonClicked.sample.data.member.id : "") =>
    ({ ...discordButtonClicked.sample, data: { ...discordButtonClicked.sample.data, messageId, button: name, member: { id: memberId, name: "Mem" } } }) as NeutralEvent;
  const settings = (over: Partial<WaitSettings> = {}): WaitSettings => ({ event: "discord.button_clicked", who: "anyone", command: "", button: "join", ...over });
  const run = { startedBy: discordCommandUsed.sample, definition: { nodes: [send("m", "join", "leave"), send("other", "vote")] }, outputs: { m: { messageId: "11" }, other: { messageId: "22" } } };

  test("only under a message this run sent, with the name it asks for", () => {
    const match = waitMatchFor(settings(), run) ?? {};
    expect(match).toEqual({ messageIds: ["11"], button: "join" });
    expect(waitMatches(match, press("11"))).toBe(true);
    expect(waitMatches(match, press("11", "JOIN"))).toBe(true);
    expect(waitMatches(match, press("11", "leave"))).toBe(false);
    // The same button under the message of another run.
    expect(waitMatches(match, press("99"))).toBe(false);
  });

  test("a press without messages to look under never matches", () => {
    expect(waitMatches({}, press("11"))).toBe(false);
    expect(waitMatches({ button: "join" }, press("11"))).toBe(false);
  });

  test("without a name every button of this run's messages counts, an edited message once", () => {
    const edit = { id: "e", type: "discord.edit_message", config: { buttons: [button("again")] } };
    const edited = { ...run, definition: { nodes: [...run.definition.nodes, edit] }, outputs: { ...run.outputs, e: { messageId: "11" } } };
    expect(waitMatchFor(settings({ button: "" }), edited)).toEqual({ messageIds: ["11", "22"] });
  });

  test("a button in a forum post can be waited for too", () => {
    const post = { id: "p", type: "discord.create_forum_post", config: { buttons: [button("join")] } };
    expect(waitMatchFor(settings(), { ...run, definition: { nodes: [post] }, outputs: { p: { messageId: "33" } } })).toEqual({ messageIds: ["33"], button: "join" });
  });

  test("the same person is the member who started it, not somebody else", () => {
    const match = waitMatchFor(settings({ who: "same" }), run) ?? {};
    expect(waitMatches(match, press("11"))).toBe(true);
    expect(waitMatches(match, press("11", "join", "999"))).toBe(false);
  });

  test("can't happen when the message was never sent", () => {
    expect(waitMatchFor(settings(), { ...run, outputs: { m: { messageId: null } } })).toBeNull();
    expect(waitMatchFor(settings(), { ...run, outputs: {} })).toBeNull();
    expect(waitMatchFor(settings({ button: "unknown" }), run)).toBeNull();
  });

  test("the same person on the other platform is known only after linking; it never turns into anyone", () => {
    const follow = settings({ event: "stream.follow", who: "same" });
    expect(waitMatchFor(settings({ who: "same" }), { ...run, startedBy: twitchFollow.sample })).toBeNull();
    expect(waitMatchFor(follow, run)).toBeNull();

    const linked = { ...run, startedBy: discordAccountLinked.sample };
    if (discordAccountLinked.sample.type !== "discord.account_linked") throw new Error("expected a link sample");
    const { member, user } = discordAccountLinked.sample.data;
    expect(waitMatchFor(settings({ who: "same" }), linked)?.personId).toBe(member.id);
    expect(waitMatchFor(follow, linked)).toEqual({ personId: user.id });
  });

  test("the other events match on what they always did", () => {
    const chatWait = settings({ event: "stream.chat_message", who: "same", command: "!yes", button: "" });
    expect(waitMatchFor(chatWait, { ...run, startedBy: chat("!start") })).toEqual({ personId: "67890", command: "!yes" });
    // Nobody started it, so anyone will do.
    expect(waitMatchFor(settings({ event: "stream.follow", who: "same" }), { ...run, startedBy: flowSchedule.sample })).toEqual({});
  });

  test("reads as a sentence, with Discord's capital", () => {
    const summary = (event: string) => flowWaitFor.summary(flowWaitFor.config.parse({ event, who: "same", seconds: 60 }));
    expect(summary("discord.button_clicked")).toEndWith("for a button press in Discord");
    expect(summary("stream.follow")).toEndWith("for a follow");
  });

  test("gives the member and the button", () => {
    expect(waitValues(press("11", "join", "42"))).toEqual({ name: "Mem", id: "42", text: "", button: "join" });
  });
});
