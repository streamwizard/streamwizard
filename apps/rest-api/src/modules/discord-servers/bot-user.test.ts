import { expect, it, mock } from "bun:test";

mock.module("@/env", () => ({ env: {} }));
const { botUserId } = await import("./bot-user");

it("reads the bot's id from its token, and is null for anything else", () => {
  const start = (id: string) => `${Buffer.from(id).toString("base64").replaceAll("=", "")}.x.y`;
  expect(botUserId(start("111111111111111111"))).toBe("111111111111111111");
  expect(botUserId(start("not an id"))).toBeNull();
  expect(botUserId("token")).toBeNull();
  expect(botUserId()).toBeNull();
});
