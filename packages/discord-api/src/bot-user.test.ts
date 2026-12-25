import { expect, test } from "bun:test";
import { botUserIdIn } from "./bot-user";

test("reads the bot's id from its token, and is null for anything else", () => {
  const start = (id: string) => `${Buffer.from(id).toString("base64").replaceAll("=", "")}.x.y`;
  expect(botUserIdIn(start("111111111111111111"))).toBe("111111111111111111");
  expect(botUserIdIn(start("not an id"))).toBeNull();
  expect(botUserIdIn("token")).toBeNull();
  expect(botUserIdIn(undefined)).toBeNull();
});
