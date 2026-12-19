import { describe, expect, it } from "bun:test";
import { EMPTY_CHALLENGE_FIELDS } from "@repo/cms";
import { minecraftVersionSchema } from "@/schemas/cms";
import {
  challengeForSave,
  challengeFromRow,
  challengeReleasesUrl,
  checkField,
  readmeSummary,
  releaseSlugFor,
  settingGroups,
  videoFromUrl,
  videoUrl,
} from "./challenge";

describe("release slug", () => {
  it("follows the post's slug until it is set", () => {
    expect(releaseSlugFor(EMPTY_CHALLENGE_FIELDS, "random-letter-blocks")).toBe("random-letter-blocks");
    expect(releaseSlugFor({ ...EMPTY_CHALLENGE_FIELDS, release_slug: "rlb" }, "random-letter-blocks")).toBe("rlb");
  });

  it("reads a stored slug equal to the post's as following it", () => {
    const stored = { ...EMPTY_CHALLENGE_FIELDS, release_slug: "random-letter-blocks", minecraft_version: "26.4.1" };
    expect(challengeFromRow(stored, "random-letter-blocks")).toMatchObject({ release_slug: "", minecraft_version: "26.4.1" });
    expect(challengeFromRow(stored, "something-else").release_slug).toBe("random-letter-blocks");
  });

  it("reads a missing or broken column as empty fields", () => {
    expect(challengeFromRow(null, "x")).toEqual(EMPTY_CHALLENGE_FIELDS);
    expect(challengeFromRow({ loader: "forge", links: { modrinth: "http://evil.example" } }, "x")).toEqual(
      EMPTY_CHALLENGE_FIELDS,
    );
  });

  it("links to the challenge's releases", () => {
    expect(challengeReleasesUrl("random-letter-blocks")).toBe(
      "https://github.com/streamwizard/minecraft-challenges/releases?q=random-letter-blocks&expanded=true",
    );
  });
});

describe("video", () => {
  it("takes YouTube links and blank", () => {
    expect(videoFromUrl("https://youtu.be/dQw4w9WgXcQ")).toEqual({ ok: true, value: { provider: "youtube", id: "dQw4w9WgXcQ" } });
    expect(videoFromUrl("  ")).toEqual({ ok: true, value: null });
    expect(videoUrl({ provider: "youtube", id: "dQw4w9WgXcQ" })).toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  });

  it("refuses Twitch and junk", () => {
    expect(videoFromUrl("https://clips.twitch.tv/SomeClip").ok).toBe(false);
    expect(videoFromUrl("not a link").ok).toBe(false);
  });
});

describe("checkField", () => {
  it("returns the cleaned value or the schema's message", () => {
    expect(checkField(minecraftVersionSchema, " 26.4.1 ")).toEqual({ ok: true, value: "26.4.1" });
    expect(checkField(minecraftVersionSchema, "latest")).toEqual({ ok: false, error: "Use a Minecraft version like 26.4.1." });
  });
});

describe("commands and settings", () => {
  const commands = [
    { command: "/challenge start", description: "Starts a round." },
    { command: "/challenge skip [letter]", description: "Skips to `letter`." },
  ];
  const settings = [
    { category: "round", name: "play-seconds", default: "60", description: "Round length.", config_key: "round.play-seconds" },
    { category: "letters", name: "pool", default: "`A` to `Z`", description: "", config_key: "" },
    { category: "round", name: "rounds", default: "10", description: "", config_key: "" },
  ];

  it("saves them as they are and reads them back", () => {
    const saved = challengeForSave({ ...EMPTY_CHALLENGE_FIELDS, commands, settings }, "random-letter-blocks");
    expect(saved).toMatchObject({ commands, settings });
    expect(challengeFromRow(saved, "random-letter-blocks")).toMatchObject({ commands, settings });
  });

  it("groups settings by category in README order", () => {
    expect(settingGroups(settings).map((group) => [group.category, group.settings.length])).toEqual([
      ["round", 2],
      ["letters", 1],
    ]);
  });

  it("sums up an import", () => {
    expect(readmeSummary({ commands, settings })).toBe("2 commands, 3 settings in 2 groups.");
    expect(readmeSummary({ commands: commands.slice(0, 1), settings: [] })).toBe("1 command, 0 settings.");
    expect(readmeSummary({ commands: [], settings: [] })).toBeNull();
  });
});
