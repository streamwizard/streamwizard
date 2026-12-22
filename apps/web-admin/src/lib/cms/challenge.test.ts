import { describe, expect, it } from "bun:test";
import { minecraftVersionSchema } from "@/schemas/cms";
import { checkField, referenceSummary } from "./challenge";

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

  it("sums up an import per block", () => {
    expect(referenceSummary("commands", { commands, settings })).toBe("2 commands.");
    expect(referenceSummary("commands", { commands: commands.slice(0, 1), settings: [] })).toBe("1 command.");
    expect(referenceSummary("settings", { commands: [], settings })).toBe("3 settings in 2 groups.");
    expect(referenceSummary("settings", { commands, settings: [] })).toBeNull();
    expect(referenceSummary("commands", { commands: [], settings })).toBeNull();
  });
});
