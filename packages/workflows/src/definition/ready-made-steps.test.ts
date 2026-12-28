import { expect, test } from "bun:test";
import { addedTypes } from "./ready-made-steps";
import { DEFINITION_SCHEMA_VERSION } from "./schema";

const CAME_WITH = ["command.used", "twitch.stream_now", "twitch.send_chat"];
const added = (...types: string[]) =>
  addedTypes({ schemaVersion: DEFINITION_SCHEMA_VERSION, nodes: types.map((type, n) => ({ id: String(n), type, config: {} })), edges: [] }, CAME_WITH);

test("fewer steps, another order and End are nothing more", () => {
  expect(added(...CAME_WITH)).toEqual([]);
  expect(added("command.used", "twitch.send_chat")).toEqual([]);
  expect(added("command.used", "twitch.send_chat", "twitch.stream_now", "flow.end", "flow.end")).toEqual([]);
});

test("one more of the same step, another step and another start are", () => {
  expect(added(...CAME_WITH, "twitch.send_chat")).toEqual(["twitch.send_chat"]);
  expect(added("command.used", "flow.wait")).toEqual(["flow.wait"]);
  expect(added("twitch.raid", "twitch.send_chat")).toEqual(["twitch.raid"]);
});
