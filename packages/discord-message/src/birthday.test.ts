import { describe, expect, test } from "bun:test";
import { birthdayMentions, type BirthdayFacts, DEFAULT_BIRTHDAY, fillBirthdayText, nameList, resolveBirthday, validateBirthday } from "./birthday";
import { validateMessage } from "./limits";
import { createMessage } from "./model";

const people = (count: number, name = (n: number) => `Name ${n}`) => Array.from({ length: count }, (_, n) => ({ id: String(n + 1), name: name(n + 1) }));
const facts = (count: number): BirthdayFacts => ({ people: people(count), serverName: "Wumpus *Wizards*" });

test("a list reads like people say it", () => {
  expect(nameList(["A"], 3)).toBe("A");
  expect(nameList(["A", "B"], 3)).toBe("A and B");
  expect(nameList(["A", "B", "C"], 3)).toBe("A, B and C");
  expect(nameList(["A", "B", "C", "D"], 3)).toBe("A, B, C and 1 other");
  expect(nameList(["A", "B", "C", "D", "E"], 3)).toBe("A, B, C and 2 others");
});

describe("fillBirthdayText", () => {
  test("names everybody with a mention, and in a title by their name", () => {
    expect(fillBirthdayText("Happy birthday {birthdays}, from {server}!", facts(2))).toBe("Happy birthday <@1> and <@2>, from Wumpus \\*Wizards\\*!");
    expect(fillBirthdayText("{birthdays} in {server}", facts(2), "plain")).toBe("Name 1 and Name 2 in Wumpus *Wizards*");
    expect(fillBirthdayText("{birthdays}", facts(5), "title")).toBe("Name 1, Name 2, Name 3 and 2 others");
  });

  test("names 25, and counts the rest", () => {
    const text = fillBirthdayText("{birthdays}", facts(30));
    expect(text.match(/<@/g)).toHaveLength(25);
    expect(text).toEndWith("<@25> and 5 others");
  });

  test("nobody else is mentioned", () => {
    const text = fillBirthdayText("@everyone {birthdays} <@&9> {server}", { people: [{ id: "1", name: "@here" }], serverName: "<@7>" });
    expect(text.match(/<@/g)).toHaveLength(1);
    expect(text).not.toContain("@everyone");
    expect(fillBirthdayText("{birthdays}", { people: [{ id: "1", name: "@everyone" }], serverName: "x" }, "plain")).not.toContain("@everyone");
  });
});

test("what the save passes fits on the busiest day", () => {
  const card = (title: string) => createMessage([{ type: "embed", title, description: "Happy birthday {birthdays}!", color: 0, fields: [], footer: "" }]);
  expect(validateBirthday(card("Happy birthday"), "Wumpus")).toEqual([]);
  expect(validateBirthday(card("Happy birthday, {birthdays}!"), "Wumpus")).toEqual([]);
  expect(validateMessage(resolveBirthday(card("Happy birthday, {birthdays}!"), { people: people(500, () => "_".repeat(32)), serverName: "Wumpus" }))).toEqual([]);
  expect(validateBirthday(card(`${"x".repeat(100)} {birthdays}`), "Wumpus")).toMatchObject([{ code: "too_long" }]);
  expect(validateBirthday(card("Hi {user}"), "Wumpus")).toMatchObject([{ code: "unknown_variable" }]);
});

test("the ping line names the same people as the text", () => {
  const { line, ids } = birthdayMentions(facts(30));
  expect(line).toBe(fillBirthdayText("{birthdays}", facts(30)));
  expect(ids).toHaveLength(25);
  expect(birthdayMentions(facts(1))).toEqual({ line: "<@1>", ids: ["1"] });
});

test("our own message can go up as it is", () => {
  expect(validateBirthday(DEFAULT_BIRTHDAY, "Wumpus")).toEqual([]);
});
