import { describe, expect, test } from "bun:test";
import { commandProblem, commandReply, CommandNameSchema, RESERVED_COMMAND_NAMES, toDiscordCommand } from "./discord-command";
import { discordCommandUsed } from "./discord-triggers";

const parse = (name: string) => CommandNameSchema.safeParse(name);

describe("a slash command's name", () => {
  test("Discord's own rules: one word in lower case of 1 to 32 characters", () => {
    for (const name of ["vote", "so-2", "über", "投票", "a".repeat(32)]) expect([name, parse(name).success]).toEqual([name, true]);
    for (const name of ["", "Vote", "two words", "vote!", "a".repeat(33), "ÜBER"]) expect([name, parse(name).success]).toEqual([name, false]);
  });

  test("the / people type in front isn't part of it", () => {
    expect(parse("/vote").data).toBe("vote");
    expect(parse(" / vote ").data).toBe("vote");
    expect(parse("/").success).toBe(false);
  });

  test("a name of our own bot is refused with a reason, also with a / in front", () => {
    for (const name of RESERVED_COMMAND_NAMES) {
      expect(parse(name).error?.issues.map((issue) => issue.message)).toEqual(["StreamWizard's own bot uses that name. Pick another one."]);
      // Otherwise it could never clash and has no place in the list.
      expect(name).toMatch(/^[a-z-]{1,32}$/);
    }
    expect(parse("/ticket").success).toBe(false);
  });
});

describe("the command in Discord", () => {
  const settings = discordCommandUsed.config.parse({ commandName: "vote", description: "Vote for a game" });

  test("takes no text unless the streamer wants one", () => {
    expect(toDiscordCommand(settings, 1000)).toEqual({ type: 1, name: "vote", description: "Vote for a game", options: [] });
  });

  test("asks for the text the way it was set up", () => {
    const [option] = toDiscordCommand({ ...settings, takesText: "required", textHint: "Which game" }, 1000).options;
    expect(option).toEqual({ type: 3, name: "text", description: "Which game", required: true, max_length: 1000 });
    // Discord refuses an option without a description.
    expect(toDiscordCommand({ ...settings, takesText: "optional" }, 1000).options[0]).toMatchObject({ required: false, description: "Your text" });
  });

  test("answers something, also when no answer was written", () => {
    expect(commandReply(settings)).toBe("On it! /vote is running.");
    expect(commandReply({ commandName: "vote", reply: "Thanks!" })).toBe("Thanks!");
  });
});

describe("commandProblem", () => {
  const vote = (serverId = "") => ({ commandName: "vote", serverId });

  test("a server has one command of each name", () => {
    expect(commandProblem(vote("1"), [vote("1")], 10)).toContain("/vote");
    expect(commandProblem(vote("1"), [vote("2")], 10)).toBeNull();
    // A command for every server is in each of them.
    expect(commandProblem(vote("1"), [vote()], 10)).toContain("/vote");
    expect(commandProblem(vote(), [vote("2")], 10)).toContain("/vote");
    expect(commandProblem(vote(), [{ commandName: "join", serverId: "" }], 10)).toBeNull();
  });

  test("the account's limit counts the ones that are on", () => {
    const others = ["a", "b"].map((commandName) => ({ commandName, serverId: "" }));
    expect(commandProblem(vote(), others, 3)).toBeNull();
    expect(commandProblem(vote(), others, 2)).toBe("You can have 2 slash commands on at a time. Switch another one off first.");
  });
});
