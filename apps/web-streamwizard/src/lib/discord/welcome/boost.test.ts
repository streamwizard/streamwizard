import { describe, expect, test } from "bun:test";
import { createMessage, isKnownTheme, BOOST_VARIABLES, parseBuiltMessage, validateMessage } from "@repo/discord-message";
import { validateBoost, validateWelcome } from "@repo/discord-message/welcome";
import { DEFAULT_BOOST, BOOST_PRESETS, BOOST_TEMPLATES, boostVariables, longBoostIssues, savedBoost } from "./boost";
import { pingsNewMember, WELCOME_MAX_ELEMENTS } from "./message";

const allowedVariables = BOOST_VARIABLES.map(({ key }) => key);
const LONG_SERVER = "A".repeat(100);

describe.each(BOOST_TEMPLATES.map((template) => [template.label, template] as const))("the template %s", (_, { message }) => {
  test("can be sent as it is, also with a long name in a server with a long name", () => {
    expect(parseBuiltMessage(message)).toEqual(message);
    expect(isKnownTheme(message.themeId)).toBe(true);
    expect(validateMessage(message, { maxElements: WELCOME_MAX_ELEMENTS, allowedVariables })).toEqual([]);
    expect(validateBoost(message, LONG_SERVER)).toEqual([]);
    expect(pingsNewMember(message)).toBe(true);
  });
});

test("everything in the menu can be added", () => {
  for (const { draft } of BOOST_PRESETS) expect(validateBoost(createMessage([draft]), "Cozy").filter(({ code }) => code === "unknown_variable")).toEqual([]);
});

test("the default is in the order a saved one has, and shows until something else is saved", () => {
  expect(JSON.stringify(parseBuiltMessage(DEFAULT_BOOST))).toBe(JSON.stringify(DEFAULT_BOOST));
  expect(savedBoost(null)).toBe(DEFAULT_BOOST);
  expect(savedBoost(JSON.parse(JSON.stringify(BOOST_TEMPLATES[1]!.message)))).toEqual(BOOST_TEMPLATES[1]!.message);
});

test("the preview has the number of boosts, which a join message doesn't offer", () => {
  expect(boostVariables("Cozy").find(({ key }) => key === "boost_count")?.sample).toBe("14");
  expect(validateWelcome(DEFAULT_BOOST, "Cozy").map(({ code }) => code)).toContain("unknown_variable");
});

test("a text that only gets too long with a long name in it is named", () => {
  const title = createMessage([{ type: "embed", title: "{server}".repeat(4), description: "Bye", color: 0, fields: [], footer: "" }]);
  expect(longBoostIssues(title, "Cozy")).toEqual([]);
  expect(longBoostIssues(title, LONG_SERVER)[0]?.message).toContain("long name");
});
