import { expect, test } from "bun:test";
import { DISCORD_ACTIVITY_EVENT, DISCORD_SERVER_CHANGED_EVENT } from "@repo/schemas/discord-live";
import { serverInMessage } from "./use-discord-changes";

const GUILD = "500000000000000021";
const message = (type: string, payload: unknown) => JSON.stringify({ type, payload });

test("only listens to its own kind of message, and only to a real server id", () => {
  expect(serverInMessage(message(DISCORD_ACTIVITY_EVENT, { guild_id: GUILD }), DISCORD_ACTIVITY_EVENT)).toBe(GUILD);
  expect(serverInMessage(message(DISCORD_SERVER_CHANGED_EVENT, { guild_id: GUILD }), DISCORD_ACTIVITY_EVENT)).toBeNull();
  expect(serverInMessage(message(DISCORD_ACTIVITY_EVENT, { guild_id: "me" }), DISCORD_ACTIVITY_EVENT)).toBeNull();
  expect(serverInMessage("hello", DISCORD_ACTIVITY_EVENT)).toBeNull();
});
