import { describe, expect, test } from "bun:test";
import { parseRoleButtonId, parseRoleMenuId, roleMenuCustomId } from "./buttons";
import { DISCORD_LIMITS, validateMessage } from "./limits";
import { createMessage } from "./model";
import { pickableRoles } from "./pickable-roles";
import { planDiscordMessages } from "./plan";
import { parseBuiltMessage, type ButtonDraft, type ElementDraft, type MenuRoleDraft, type RoleMenuDraft } from "./schema";
import { resolveMessage } from "./variables";

const RED = "123456789012345678";
const BLUE = "123456789012345679";
const line = (patch: Partial<MenuRoleDraft> = {}): MenuRoleDraft => ({ roleId: RED, label: "Red", description: "", emoji: "", ...patch });
const menu = (roles: MenuRoleDraft[], patch: Partial<RoleMenuDraft> = {}): RoleMenuDraft => ({ type: "roles", placeholder: "Pick a color", onlyOne: false, roles, ...patch });
const both = [line(), line({ roleId: BLUE, label: "Blue", description: "Like the sky", emoji: "💙" })];
const text: ElementDraft = { type: "embed", title: "Hi", description: "", color: 0, fields: [], footer: "" };
const button = (roleId: string): ButtonDraft => ({ kind: "role", label: " Red ", roleId, style: "primary" });

describe("in Discord", () => {
  const rowsOf = (...drafts: ElementDraft[]) => planDiscordMessages(createMessage(drafts)).map((planned) => (planned.kind === "banner" ? [] : planned.components));

  test("is a dropdown where nothing has to be picked", () => {
    const message = createMessage([menu(both)]);
    const [planned] = planDiscordMessages(message);
    expect(planned).toMatchObject({ kind: "embeds", embeds: [] });
    expect(planned?.kind === "embeds" && planned.components).toEqual([
      {
        type: 1,
        components: [
          {
            type: 3,
            custom_id: `roles:${message.elements[0]!.id}`,
            placeholder: "Pick a color",
            min_values: 0,
            max_values: 2,
            options: [
              { value: RED, label: "Red" },
              { value: BLUE, label: "Blue", description: "Like the sky", emoji: { name: "💙" } },
            ],
          },
        ],
      },
    ]);
  });

  test("takes one role when somebody can have only one, and leaves an empty text out", () => {
    const [row] = rowsOf(menu(both, { onlyOne: true, placeholder: " " })).flat();
    const dropdown = row?.type === 1 ? row.components[0] : undefined;
    expect(dropdown).toMatchObject({ type: 3, max_values: 1 });
    expect(dropdown).not.toHaveProperty("placeholder");
  });

  test("stands with the buttons under the same text, five rows at most", () => {
    const buttons: ElementDraft = { type: "buttons", buttons: [button(RED)] };
    expect(rowsOf(text, buttons, menu(both)).map((rows) => rows.length)).toEqual([2]);
    expect(rowsOf(text, buttons, buttons, buttons, buttons, menu(both), menu(both)).map((rows) => rows.length)).toEqual([5, 1]);
  });
});

test("the custom id reads back, and no other one does", () => {
  expect(parseRoleMenuId(roleMenuCustomId("x".repeat(64)))).toEqual({ menuId: "x".repeat(64) });
  for (const customId of ["roles", "roles:", "roles:a:b", "role:a", `built:role:a:${RED}`, `roles:${"x".repeat(65)}`]) expect(parseRoleMenuId(customId)).toBeNull();
  expect(parseRoleButtonId(roleMenuCustomId("abc"))).toBeNull();
});

describe("rules", () => {
  const issuesOf = (...args: Parameters<typeof menu>) => validateMessage(createMessage([menu(...args)])).map(({ code }) => code);

  test("a good one passes, alone too", () => {
    expect(issuesOf(both)).toEqual([]);
  });

  test("it needs roles, each with a name and only once", () => {
    expect(issuesOf([])).toEqual(["roles_empty"]);
    expect(issuesOf([line({ roleId: "" })])).toEqual(["role_incomplete"]);
    expect(issuesOf([line({ label: " " })])).toEqual(["role_incomplete"]);
    expect(issuesOf([line(), line({ label: "Red again" })])).toEqual(["role_incomplete"]);
    expect(issuesOf([line({ emoji: "red" })])).toEqual(["role_incomplete"]);
  });

  test("it keeps to Discord's limits", () => {
    const many = (count: number) => Array.from({ length: count }, (_, i) => line({ roleId: `1234567890123456${10 + i}` }));
    expect(issuesOf(many(DISCORD_LIMITS.menuRoles))).toEqual([]);
    expect(issuesOf(many(DISCORD_LIMITS.menuRoles + 1))).toEqual(["too_many_roles"]);
    expect(issuesOf([line({ label: "x".repeat(101), description: "x".repeat(101) })], { placeholder: "x".repeat(151) })).toEqual(["too_long", "too_long", "too_long"]);
  });
});

test("its words take placeholders, and the stored shape parses", () => {
  const message = createMessage([menu([line({ label: "[server.name]", description: "In [server.name]" })], { placeholder: "[server.name]!" })]);
  expect(parseBuiltMessage(JSON.parse(JSON.stringify(message)))).toEqual(message);
  expect(validateMessage(message, { allowedVariables: [] })).toMatchObject([{ code: "unknown_variable" }]);
  expect(resolveMessage(message, { "server.name": "A\\*B" }).elements[0]).toMatchObject({ placeholder: "A*B!", roles: [{ label: "A*B", description: "In A*B" }] });
});

describe("the roles people can pick in a message", () => {
  test("are those of its buttons and dropdowns, without the ones nobody picked yet", () => {
    const message = createMessage([{ type: "buttons", buttons: [button(""), button(RED)] }, menu([line({ roleId: "" }), line({ roleId: BLUE, label: "Blue" })])]);
    const [row, dropdown] = message.elements;
    expect(pickableRoles(message)).toEqual([
      { partId: row?.type === "buttons" ? row.buttons[1]!.id : "", from: "button", roleId: RED, label: "Red", insteadOf: [] },
      { partId: dropdown!.id, from: "dropdown", roleId: BLUE, label: "Blue", insteadOf: [] },
    ]);
    expect(pickableRoles(null)).toEqual([]);
  });

  test("a button in a row for only one says which roles come off", () => {
    const row = (onlyOne?: boolean) => createMessage([{ type: "buttons", onlyOne, buttons: [button(RED), button(BLUE), button("")] }]);
    expect(pickableRoles(row(true)).map(({ insteadOf }) => insteadOf)).toEqual([[BLUE], [RED]]);
    expect(pickableRoles(row()).map(({ insteadOf }) => insteadOf)).toEqual([[], []]);
  });
});
