import { expect, test } from "bun:test";
import { messageType } from "./use-live-changes";

test("reads the kind of a message, whatever comes in", () => {
  expect(messageType('{"type":"streamwizard.viewer_queue","payload":{}}')).toBe("streamwizard.viewer_queue");
  expect(["", "null", "[]", "{", '"text"'].map(messageType)).toEqual([null, null, null, null, null]);
});
