import { describe, expect, test } from "bun:test";
import { twitchChatMessage, twitchFollow, twitchGiftSub } from "../catalog/twitch";
import type { NeutralEvent } from "../events/types";
import { waitMatches, waitValues } from "./waits";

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
