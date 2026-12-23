import { expect, test } from "bun:test";
import { STREAMWIZARD_BOT_USER_ID } from "@repo/twitch-api";
import { banHandler, moderatorHandler, suspiciousHandler } from "./bans";
import { warnHandler } from "./moderation-actions";
import { ctx, scope, servicesWith } from "./test-kit";
import { timeoutHandler } from "./timeout";

const userId = STREAMWIZARD_BOT_USER_ID;
const LEFT_ALONE = { skip: "That's the StreamWizard bot, so we left it alone." };

test("no step shuts our own bot out of the channel", async () => {
  // No Twitch call is there to be made: one would throw.
  const services = servicesWith({});
  const run = { scope, ctx, services };
  expect(await timeoutHandler.run({ config: { userId, seconds: 60, reason: "" }, ...run })).toEqual(LEFT_ALONE);
  expect(await banHandler.run({ config: { userId, state: "ban" }, ...run })).toEqual(LEFT_ALONE);
  expect(await moderatorHandler.run({ config: { userId, state: "remove" }, ...run })).toEqual(LEFT_ALONE);
  expect(await suspiciousHandler.run({ config: { userId, state: "restrict" }, ...run })).toEqual(LEFT_ALONE);
  expect(await warnHandler.run({ config: { userId, reason: "Spam" }, ...run })).toEqual(LEFT_ALONE);
});

test("undoing any of that still works", async () => {
  const calls: string[] = [];
  const moderation = {
    unbanUser: async () => void calls.push("unban"),
    setModerator: async () => void calls.push("mod"),
    setSuspiciousStatus: async () => void calls.push("clear"),
  };
  const run = { scope, ctx, services: servicesWith({ moderation }) };
  await banHandler.run({ config: { userId, state: "unban" }, ...run });
  await moderatorHandler.run({ config: { userId, state: "add" }, ...run });
  await suspiciousHandler.run({ config: { userId, state: "clear" }, ...run });
  expect(calls).toEqual(["unban", "mod", "clear"]);
});
