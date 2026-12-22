import { describe, expect, it } from "bun:test";
import {
  challengeReadmeRawUrl,
  challengeSourceUrl,
  challengeTagPrefix,
  isChallengeLink,
  isValidMinecraftVersion,
  parseChallengeFields,
} from "./challenge";

describe("parseChallengeFields", () => {
  it("is null without fields", () => {
    expect(parseChallengeFields(null)).toBeNull();
    expect(parseChallengeFields([])).toBeNull();
  });

  it("keeps valid fields", () => {
    expect(
      parseChallengeFields({
        release_slug: "random-letter-blocks",
        loader: "fabric",
        minecraft_version: "26.4.1",
        links: { modrinth: "https://modrinth.com/plugin/x", hangar: "https://hangar.papermc.io/streamwizard/X" },
      }),
    ).toEqual({
      release_slug: "random-letter-blocks",
      loader: "fabric",
      minecraft_version: "26.4.1",
      links: { modrinth: "https://modrinth.com/plugin/x", hangar: "https://hangar.papermc.io/streamwizard/X" },
      commands: [],
      settings: [],
    });
  });

  it("drops what it doesn't trust", () => {
    expect(
      parseChallengeFields({
        release_slug: "../etc",
        loader: "forge",
        minecraft_version: "latest",
        links: { modrinth: "https://evil.example/modrinth.com", curseforge: "http://curseforge.com/x" },
      }),
    ).toEqual({
      release_slug: "",
      loader: "paper",
      minecraft_version: "",
      links: {},
      commands: [],
      settings: [],
    });
  });
});

describe("challenge commands and settings", () => {
  it("keeps clean rows and drops junk", () => {
    const fields = parseChallengeFields({
      commands: [{ command: "/challenge start", description: "Start  it" }, { command: "start", description: "" }, "x"],
      settings: [
        {
          category: "round",
          name: "play-seconds",
          default: "60",
          description: "Free play",
          config_key: "play-seconds",
        },
        { category: "", name: "orphan" },
      ],
    });
    expect(fields?.commands).toEqual([{ command: "/challenge start", description: "Start it" }]);
    expect(fields?.settings).toEqual([
      { category: "round", name: "play-seconds", default: "60", description: "Free play", config_key: "play-seconds" },
    ]);
  });
});

describe("challenge repo URLs", () => {
  it("points plugins and mods at their folders", () => {
    expect(challengeReadmeRawUrl("paper", "random-letter-blocks")).toBe(
      "https://raw.githubusercontent.com/streamwizard/minecraft-challenges/main/plugins/random-letter-blocks/README.md",
    );
    expect(challengeSourceUrl("fabric", "x")).toBe(
      "https://github.com/streamwizard/minecraft-challenges/tree/main/mods/x",
    );
  });
});

describe("isChallengeLink", () => {
  it("checks the platform host", () => {
    expect(isChallengeLink("curseforge", "https://www.curseforge.com/minecraft/mc-mods/x")).toBe(true);
    expect(isChallengeLink("curseforge", "https://curseforge.com.evil.example/")).toBe(false);
    expect(isChallengeLink("hangar", "not a url")).toBe(false);
  });
});

describe("isValidMinecraftVersion", () => {
  it.each(["26.4.1", "1.21", "26.4.1-rc1"])("accepts %p", (v) => expect(isValidMinecraftVersion(v)).toBe(true));
  it.each(["", "latest", "26", "26.4.1 "])("rejects %p", (v) => expect(isValidMinecraftVersion(v)).toBe(false));
});

describe("challengeTagPrefix", () => {
  it("matches the release workflow's tags", () => {
    expect(challengeTagPrefix("random-letter-blocks")).toBe("random-letter-blocks/v");
  });
});
