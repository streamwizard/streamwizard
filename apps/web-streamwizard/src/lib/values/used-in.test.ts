import { expect, test } from "bun:test";
import { checkIn, deathCounter } from "@repo/workflows/templates/templates";
import { valuesUsedIn } from "./used-in";

const options = { overlayItemId: null };

test("lists every workflow of a value once, and skips one it can't read", () => {
  const { channel, viewer } = valuesUsedIn([
    { id: "1", name: "Death counter", enabled: true, definition: deathCounter.build(options) },
    { id: "2", name: "Check-in", enabled: false, definition: checkIn.build(options) },
    { id: "3", name: "Another", enabled: false, definition: deathCounter.build(options) },
    { id: "4", name: "Never saved", enabled: false, definition: null },
  ]);
  expect([...channel]).toEqual([["deaths", [{ id: "1", name: "Death counter", enabled: true }, { id: "3", name: "Another", enabled: false }]]]);
  expect([...viewer]).toEqual([["visits", [{ id: "2", name: "Check-in", enabled: false }]]]);
});
