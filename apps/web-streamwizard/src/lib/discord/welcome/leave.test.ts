import { describe, expect, test } from "bun:test";
import { createMessage, isKnownTheme, LEAVE_VARIABLES, parseBuiltMessage, validateMessage } from "@repo/discord-message";
import { validateLeave } from "@repo/discord-message/welcome";
import { DEFAULT_LEAVE, LEAVE_PRESETS, LEAVE_TEMPLATES, leaveVariables, longLeaveIssues, savedLeave } from "./leave";
import { pingsNewMember, WELCOME_MAX_ELEMENTS } from "./message";

const allowedVariables = LEAVE_VARIABLES.map(({ key }) => key);
const LONG_SERVER = "A".repeat(100);

describe.each(LEAVE_TEMPLATES.map((template) => [template.label, template] as const))("the template %s", (_, { message }) => {
  test("can be sent as it is, also with a long name in a server with a long name, and pings nobody", () => {
    expect(parseBuiltMessage(message)).toEqual(message);
    expect(isKnownTheme(message.themeId)).toBe(true);
    expect(validateMessage(message, { maxElements: WELCOME_MAX_ELEMENTS, allowedVariables })).toEqual([]);
    expect(validateLeave(message, LONG_SERVER)).toEqual([]);
    expect(pingsNewMember(message)).toBe(false);
  });
});

test("everything in the menu can be added", () => {
  for (const { draft } of LEAVE_PRESETS) expect(validateLeave(createMessage([draft]), "Cozy").filter(({ code }) => code === "unknown_variable")).toEqual([]);
});

test("the default is in the order a saved one has, and shows until something else is saved", () => {
  expect(JSON.stringify(parseBuiltMessage(DEFAULT_LEAVE))).toBe(JSON.stringify(DEFAULT_LEAVE));
  expect(savedLeave(null)).toBe(DEFAULT_LEAVE);
  expect(savedLeave(JSON.parse(JSON.stringify(LEAVE_TEMPLATES[1]!.message)))).toEqual(LEAVE_TEMPLATES[1]!.message);
});

test("there is no variable that mentions somebody", () => {
  expect(leaveVariables("Cozy").map(({ key }) => key)).toEqual(["name", "username", "account_created", "server", "member_count"]);
  const mention = createMessage([{ type: "embed", title: "", description: "Bye {user}", color: 0, fields: [], footer: "" }]);
  expect(validateLeave(mention, "Cozy").map(({ code }) => code)).toEqual(["unknown_variable"]);
});

test("a text that only gets too long with a long name in it is named", () => {
  const title = createMessage([{ type: "embed", title: "{server}".repeat(4), description: "Bye", color: 0, fields: [], footer: "" }]);
  expect(longLeaveIssues(title, "Cozy")).toEqual([]);
  expect(longLeaveIssues(title, LONG_SERVER)[0]?.message).toContain("long name");
});
