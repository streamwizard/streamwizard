import { expect, test } from "bun:test";
import { RELAY_MESSAGE_CASES } from "./cases/viewer-relay";
import { relayMessageSchema } from "./viewer-relay";

test("there is a case for every relay message, and the app takes each unchanged", () => {
  const types = relayMessageSchema.options.map((option) => option.shape.type.value);
  expect(RELAY_MESSAGE_CASES.map((message) => message.type).sort()).toEqual([...types].sort());
  for (const message of RELAY_MESSAGE_CASES) expect(relayMessageSchema.parse(message)).toEqual(message);
});
