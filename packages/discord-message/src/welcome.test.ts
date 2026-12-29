import { describe, expect, test } from "bun:test";
import { validateMessage } from "./limits";
import { createMessage } from "./model";
import { WELCOME_VARIABLES } from "./variables";
import { fillWelcomeText, resolveWelcome, validateWelcome, type WelcomeFacts, withEachText } from "./welcome";

const facts: WelcomeFacts = {
  userId: "123456789012345678",
  userName: "Wum_pus",
  accountName: "wumpus_plays",
  accountCreated: Date.UTC(2019, 4, 13, 23, 59),
  serverName: "Wumpus *Wizards*",
  memberCount: 1204,
};
const MENTION = "<@123456789012345678>";

describe("fillWelcomeText", () => {
  test("fills the variables, and leaves other braces as typed", () => {
    expect(fillWelcomeText("Hi {user}, welcome to {server}. You are number {member_count}. {typo} {}", facts)).toBe(
      `Hi ${MENTION}, welcome to Wumpus \\*Wizards\\*. You are number 1,204. {typo} {}`,
    );
  });

  test("the rest about the member pings nobody", () => {
    expect(fillWelcomeText("{name} is {username}, on Discord since {account_created}", facts)).toBe(
      "Wum\\_pus is wumpus\\_plays, on Discord since 13 May 2019",
    );
    expect(fillWelcomeText("{username}", facts, "plain")).toBe("wumpus_plays");
    expect(fillWelcomeText("{name}", { ...facts, userName: "<@99>" })).not.toContain("<@");
  });

  test("a member number reads like people say it", () => {
    const numbers = [1, 2, 3, 4, 11, 12, 13, 21, 102, 1204].map((memberCount) => fillWelcomeText("{member_number}", { ...facts, memberCount }));
    expect(numbers).toEqual(["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "102nd", "1,204th"]);
  });

  test("the new member is the only mention left", () => {
    const text = fillWelcomeText("@everyone {user} <@99> <@&98> @{server} <{server}", { ...facts, serverName: "everyone" });
    expect(text.match(/<@/g)).toHaveLength(1);
    expect(text).toContain(MENTION);
    expect(text).not.toMatch(/@everyone/);
    expect(fillWelcomeText("<{server}", { ...facts, serverName: "@99>" })).not.toContain("<@");
  });

  test("a name that looks like a variable isn't filled in again", () => {
    expect(fillWelcomeText("{server}", { ...facts, serverName: "{user}" })).toBe("{user}");
  });

  test("where Discord shows no mention, the name stands there", () => {
    expect(fillWelcomeText("{user}", facts, "title")).toBe("Wum\\_pus");
    expect(fillWelcomeText("{user}", facts, "plain")).toBe("Wum_pus");
    expect(fillWelcomeText("{user}", { ...facts, userName: "@everyone" }, "plain")).not.toContain("@everyone");
  });
});

describe("validateWelcome", () => {
  const titled = (title: string) => createMessage([{ type: "embed", title, description: "Hi", color: 0, fields: [], footer: "" }]);

  test("what it passes fits for every name, in every spot", () => {
    const text = (max: number, room: number) => `${"x".repeat(max - room)}{user}`;
    const message = createMessage([
      { type: "embed", title: text(256, 64), description: text(4096, 23), color: 0, fields: [], footer: "" },
      { type: "foldout", items: [{ label: text(100, 64), description: "", text: text(4000, 23), expanded: false }] },
    ]);
    expect(validateWelcome(message, "Wumpus")).toEqual([]);
    for (const userName of ["_".repeat(32), "@here".repeat(6), "😀".repeat(32), "<@".repeat(16), "\\".repeat(32)]) {
      expect(validateMessage(resolveWelcome(message, { ...facts, userId: "9".repeat(20), userName }))).toEqual([]);
    }
  });

  test("refuses a text that only fits as long as names are short", () => {
    const message = titled(`${"x".repeat(240)} {user}`);
    expect(validateMessage(message)).toEqual([]);
    expect(validateWelcome(message, "Wumpus")).toMatchObject([
      { code: "too_long", elementId: message.elements[0]!.id, message: "With a long name filled in: Embed title is 305 characters. Discord allows 256." },
    ]);
    expect(validateWelcome(titled(`${"x".repeat(200)} {server}`), "W".repeat(100))).toMatchObject([{ code: "too_long" }]);
    // An underscore is escaped, so it counts for two.
    expect(validateWelcome(titled(`${"x".repeat(193)}{username}`), "Wumpus")).toMatchObject([{ code: "too_long" }]);
    expect(validateWelcome(titled(`${"x".repeat(192)}{username}`), "Wumpus")).toEqual([]);
  });

  test("shows the plain problems as they are", () => {
    expect(validateWelcome(titled("Hi {usr}"), "Wumpus")).toMatchObject([
      { code: "unknown_variable", message: "{usr} isn't a variable here, so Discord would show it as typed." },
    ]);
  });
});

test("resolveWelcome fills every element by what Discord shows there", () => {
  const message = createMessage([
    { type: "embed", title: "Hi {user}", description: "{user}", color: 0, fields: [{ name: "{user}", value: "{user}", inline: false }], footer: "{user}", author: { name: "{user}" } },
    { type: "buttons", buttons: [{ kind: "link", label: "{user}", url: "https://twitch.tv" }] },
    { type: "foldout", items: [{ label: "{user}", description: "{user}", text: "{user}", expanded: false }] },
    { type: "banner", text: "{user}", image: null },
  ]);
  expect(validateMessage(message, { allowedVariables: WELCOME_VARIABLES.map((v) => v.key) })).toEqual([]);
  expect(resolveWelcome(message, facts).elements).toMatchObject([
    { title: "Hi Wum\\_pus", description: MENTION, fields: [{ name: "Wum\\_pus", value: MENTION }], footer: "Wum_pus", author: { name: "Wum_pus" } },
    { buttons: [{ label: "Wum_pus" }] },
    { items: [{ label: "Wum_pus", description: "Wum_pus", text: MENTION }] },
    { text: "Wum_pus" },
  ]);
});

test("another text goes in the first text block, and the rest stays", () => {
  const embed = (description: string) => ({ type: "embed" as const, title: "Hi", description, color: 0, fields: [], footer: "" });
  const message = createMessage([{ type: "banner", text: "Welcome", image: null }, embed("one"), embed("rules")]);
  const all = withEachText(message, ["two", "three"]);
  expect(all[0]).toBe(message);
  expect(all.map(({ elements }) => elements.map((element) => (element.type === "embed" ? element.description : element.type)))).toEqual([
    ["banner", "one", "rules"],
    ["banner", "two", "rules"],
    ["banner", "three", "rules"],
  ]);
  const banner = createMessage([{ type: "banner", text: "Welcome", image: null }]);
  expect(withEachText(banner, ["two"])).toEqual([banner]);
});
