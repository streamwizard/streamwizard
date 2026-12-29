import { describe, expect, test } from "bun:test";
import { isKnownTheme, parseBuiltMessage, validateMessage, WELCOME_VARIABLES } from "@repo/discord-message";
import { validateWelcome } from "@repo/discord-message/welcome";
import { pingsNewMember, WELCOME_MAX_ELEMENTS } from "./message";
import { WELCOME_TEMPLATES } from "./templates";

const allowedVariables = WELCOME_VARIABLES.map(({ key }) => key);

describe.each(WELCOME_TEMPLATES.map((template) => [template.label, template] as const))("the template %s", (_, { message }) => {
  test("can be sent as it is, also with a long name in a server with a long name", () => {
    expect(parseBuiltMessage(message)).toEqual(message);
    expect(isKnownTheme(message.themeId)).toBe(true);
    expect(validateMessage(message, { maxElements: WELCOME_MAX_ELEMENTS, allowedVariables })).toEqual([]);
    expect(validateWelcome(message, "A".repeat(100))).toEqual([]);
  });

  test("pings the new member", () => {
    expect(pingsNewMember(message)).toBe(true);
  });
});
