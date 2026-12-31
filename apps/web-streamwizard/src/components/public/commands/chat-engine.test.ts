import { expect, test } from "bun:test";
import { reply, say, START_ANSWERS } from "./chat-engine";

test("answers a command, whatever the capitals", () => {
  expect(reply("!Uptime", START_ANSWERS).says).toContain("live for");
});

test("stays quiet for talk, and for a command that isn't there", () => {
  for (const message of ["hello", "!nope", "!constructor", "!", ""]) expect(reply(message, START_ANSWERS).says).toBeNull();
});

test("a command added from chat works, can change, and can go", () => {
  const added = reply("!cmd add !rules Be nice", START_ANSWERS);
  expect(added.says).toBe("Added !rules | You can use it now");
  expect(reply("!rules", added.answers).says).toBe("Be nice");
  expect(reply("!commands", added.answers).says).toContain("!rules");
  const changed = reply("!cmd edit !rules Be very nice", added.answers);
  expect(reply("!rules", changed.answers).says).toBe("Be very nice");
  const gone = reply("!cmd remove !rules", changed.answers);
  expect(gone.says).toBe("Removed !rules");
  expect(reply("!rules", gone.answers).says).toBeNull();
});

test("refuses what the real one refuses", () => {
  expect(reply("!cmd add !uptime now", START_ANSWERS).says).toContain("already there");
  expect(reply("!cmd add !ban /ban everyone", START_ANSWERS).says).toContain("can't be a command");
  expect(reply("!cmd remove !quote", START_ANSWERS).says).toContain("dashboard");
  expect(reply("!cmd edit !rules hi", START_ANSWERS).says).toContain("There's no !rules");
  expect(reply("!cmd", START_ANSWERS).says).toContain("How to use");
});

test("every line in the chat has an id of its own", () => {
  const lines = say(say([], "!uptime", "2 hours"), "hello", null);
  expect(lines.map(({ text }) => text)).toEqual(["!uptime", "2 hours", "hello"]);
  expect(new Set(lines.map(({ id }) => id)).size).toBe(3);
});
