import { describe, expect, test } from "bun:test";
import type { DiscordServerChoices } from "@/lib/workflows/discord-choices";
import { type DiscordPickInput, pickOptions, savedPick, unreadServers } from "./discord-pick";

const home: DiscordServerChoices = {
  id: "1",
  name: "Home",
  channels: [
    { id: "10", name: "#general", category: "Chat", isAnnouncement: false },
    { id: "11", name: "#clips", category: "Stream", isAnnouncement: false },
  ],
  forums: [{ id: "30", name: "ideas", category: "Chat", tags: [], needsTag: false }],
  voices: [{ id: "40", name: "Lounge", category: "Chat" }],
  roles: [
    { id: "20", name: "Admin", color: null, notAllowed: "It can moderate." },
    { id: "21", name: "Regulars", color: "#9146ff", notAllowed: null },
  ],
  problem: null,
};
const second: DiscordServerChoices = { ...home, id: "2", name: "Second", channels: [{ id: "12", name: "#general", category: "Chat", isAnnouncement: false }], forums: [], roles: [] };
const silent: DiscordServerChoices = { id: "3", name: "Silent", channels: [], forums: [], voices: [], roles: [], problem: "Discord didn't answer." };

const channels = (servers: DiscordServerChoices[]): DiscordPickInput => ({ kind: "channel", servers });
const roles = (assignable: boolean): DiscordPickInput => ({ kind: "role", servers: [home], assignable });

describe("what a picker lists", () => {
  test("one server: its channels under Discord's own categories", () => {
    expect(pickOptions(channels([home])).map(({ label, group, detail }) => [label, group, detail])).toEqual([
      ["#general", "Chat", undefined],
      ["#clips", "Stream", undefined],
    ]);
  });

  test("forums only where a post goes, and channels only where a message goes", () => {
    expect(pickOptions({ kind: "forum", servers: [home] }).map(({ value, label }) => [value, label])).toEqual([["30", "ideas"]]);
    expect(pickOptions(channels([home])).map(({ value }) => value)).not.toContain("30");
    expect(pickOptions({ kind: "voice channel", servers: [home] }).map(({ value, label }) => [value, label])).toEqual([["40", "Lounge"]]);
  });

  test("more servers: under the server's name, so two channels with one name can be told apart", () => {
    expect(pickOptions(channels([home, second])).map(({ value, group, detail }) => [value, group, detail])).toEqual([
      ["10", "Home", "Chat"],
      ["11", "Home", "Stream"],
      ["12", "Second", "Chat"],
    ]);
  });

  test("a role the bot may not give is greyed out with the reason, but only where the bot gives it", () => {
    expect(pickOptions(roles(true)).map((option) => option.disabledReason)).toEqual(["It can moderate.", undefined]);
    expect(pickOptions(roles(false)).map((option) => option.disabledReason)).toEqual([undefined, undefined]);
  });
});

describe("what a picker says about the one a step holds", () => {
  test("nothing when it's in the list, or when nothing is picked", () => {
    expect(savedPick("10", channels([home]))).toEqual({ label: null, notice: null, wrong: false });
    expect(savedPick("", channels([home]))).toEqual({ label: null, notice: null, wrong: false });
  });

  test("one that's gone is hidden or deleted, and a role is deleted", () => {
    expect(savedPick("99", channels([home]))).toMatchObject({ label: "Hidden or deleted channel", wrong: true });
    expect(savedPick("99", roles(true))).toMatchObject({ label: "Deleted role", notice: expect.stringContaining("this role") });
    expect(savedPick("10", { kind: "forum", servers: [home] })).toMatchObject({ label: "Hidden or deleted forum", notice: expect.stringContaining("this forum"), wrong: true });
    expect(savedPick("10", { kind: "voice channel", servers: [home] })).toMatchObject({ label: "Hidden or deleted voice channel", notice: expect.stringContaining("this voice channel"), wrong: true });
  });

  test("while Discord doesn't answer for a server nobody says it's deleted", () => {
    const saved = savedPick("99", channels([home, silent]));
    expect(saved.label).toBe("Your saved channel");
    expect(saved.notice).toContain("still set");
    expect(saved.wrong).toBe(false);
  });

  test("a server without lists says why, by its name when there are more", () => {
    expect(unreadServers(channels([silent]))).toEqual(["Discord didn't answer."]);
    expect(unreadServers(channels([home, silent]))).toEqual(["Silent: Discord didn't answer."]);
  });

  test("a role that can't be given any more says why, only where the bot gives it", () => {
    expect(savedPick("20", roles(true))).toMatchObject({ notice: "It can moderate.", wrong: true });
    expect(savedPick("20", roles(false)).notice).toBeNull();
  });
});
