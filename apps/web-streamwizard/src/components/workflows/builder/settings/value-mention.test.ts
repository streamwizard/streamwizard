import { describe, expect, test } from "bun:test";
import type { WorkflowVariable } from "@repo/workflows/definition/variables";
import { mentionAt, rankValues } from "./value-mention";

const v = (path: string, label: string, source: string): WorkflowVariable => ({ path, label, type: "string", source });
const VALUES = [
  v("event.from.name", "Raider's name", "Someone raids me"),
  v("event.from.login", "Raider's username", "Someone raids me"),
  v("event.viewers", "Viewer count", "Someone raids me"),
  v("steps.n1.messageId", "Sent message id", "Send chat message"),
  v("global.random_number", "Random number (1 to 100)", "Always"),
  v("global.date", "Today's date", "Always"),
];

describe("mentionAt", () => {
  test("the query runs from the @ to the caret", () => {
    expect(mentionAt("Thanks @ra")).toEqual({ start: 7, query: "ra" });
    expect(mentionAt("@")).toEqual({ start: 0, query: "" });
  });

  test("plain text stays plain", () => {
    expect(mentionAt("Thanks")).toBeNull();
    expect(mentionAt("Thanks @ ")).toBeNull();
    expect(mentionAt("@someone hi")).toBeNull();
    expect(mentionAt("mail me@home")).toBeNull();
    expect(mentionAt(`@${"x".repeat(31)}`)).toBeNull();
  });
});

describe("rankValues", () => {
  const labels = (query: string) => rankValues(VALUES, query).map((value) => value.label);

  test("an empty query lists everything in order", () => {
    expect(labels("")).toEqual(VALUES.map((value) => value.label));
  });

  test("label starts rank first, then word starts", () => {
    expect(labels("ra").slice(0, 3)).toEqual(["Raider's name", "Raider's username", "Random number (1 to 100)"]);
    expect(labels("count")[0]).toBe("Viewer count");
    expect(labels("date")[0]).toBe("Today's date");
  });

  test("letters in order match, and the source counts too", () => {
    expect(labels("rnm")).toContain("Raider's name");
    expect(labels("always")).toEqual(["Random number (1 to 100)", "Today's date"]);
    expect(labels("zzz")).toEqual([]);
  });
});
