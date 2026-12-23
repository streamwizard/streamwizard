import { expect, test } from "bun:test";
import { createKnownEventTypes } from "./event-types";

test("while the database is away the last known event types count, for an hour", async () => {
  let now = 0;
  let away = false;
  const eventTypes = createKnownEventTypes(async () => {
    if (away) throw new Error("db away");
    return ["stream.raid"];
  }, () => now);
  expect(await eventTypes("u1")).toEqual(["stream.raid"]);
  away = true;
  now = 31_000;
  expect(await eventTypes("u1")).toEqual(["stream.raid"]);
  await expect(eventTypes("someone-new")).rejects.toThrow("db away");
  now = 61 * 60_000;
  await expect(eventTypes("u1")).rejects.toThrow("db away");
});
