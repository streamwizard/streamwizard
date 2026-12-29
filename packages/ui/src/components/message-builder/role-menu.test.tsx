import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { type ButtonsElement, createMenuRole, createMessage, type ElementDraft, type RoleMenuElement as RoleMenu } from "@repo/discord-message";
import { ButtonsPanel } from "./panels/buttons-panel";
import { RoleMenuPanel, withRole } from "./panels/role-menu-panel";
import { RoleMenuElement } from "./role-menu-element";

const ROLES = [
  { id: "1", name: "Red" },
  { id: "2", name: "Blue" },
];
const nothing = () => {};
const make = <T,>(draft: ElementDraft) => createMessage([draft]).elements[0] as T;
const menu = (patch: Partial<RoleMenu> = {}) =>
  make<RoleMenu>({ type: "roles", placeholder: "Pick a color", onlyOne: false, roles: [{ roleId: "1", label: "Red", description: "Hot", emoji: "🔥" }, { roleId: "2", label: "", description: "", emoji: "" }], ...patch });

test("the preview shows the text, and what is in the list once it is open", () => {
  const draw = (value: RoleMenu) => renderToStaticMarkup(<RoleMenuElement menu={value} variables={[]} />);
  expect(draw(menu())).toMatch(/aria-expanded="false".*Pick a color.*<ul[^>]*hidden="".*🔥.*Red.*Hot.*No name/);
  expect(draw(menu({ placeholder: "" }))).toContain("Make a selection");
});

describe("the settings", () => {
  const draw = (value: RoleMenu) => renderToStaticMarkup(<RoleMenuPanel menu={value} roles={ROLES} onChange={nothing} />);

  test("are about one role at a time, and offer no role twice", () => {
    const html = draw(menu());
    expect(html).toMatch(/aria-pressed="true"[^>]*><span class="truncate">🔥 Red/);
    expect([...html.matchAll(/<option[^>]*>([^<]+)/g)].map(([, name]) => name)).toEqual(["Red"]);
    expect(html).toContain("What somebody doesn&#x27;t pick comes off");
    expect(draw(menu({ onlyOne: true }))).toContain("takes the old one off");
  });

  test("stop at what Discord takes", () => {
    const full = menu({ roles: Array.from({ length: 25 }, () => createMenuRole()) });
    expect(draw(full)).not.toContain("Add a role");
    expect(draw(menu({ roles: [] }))).toContain("Add a role");
  });
});

test("a role brings its name, unless somebody typed one", () => {
  const empty = createMenuRole();
  const red = withRole(empty, "1", ROLES);
  expect(red).toMatchObject({ roleId: "1", label: "Red" });
  expect(withRole(red, "2", ROLES).label).toBe("Blue");
  expect(withRole({ ...red, label: "Fire" }, "2", ROLES).label).toBe("Fire");
});

test("only one of these is for a row with more than one role", () => {
  const panel = (count: number, onlyOne?: boolean) => {
    const row = make<ButtonsElement>({ type: "buttons", onlyOne, buttons: Array.from({ length: count }, () => ({ kind: "role" as const, label: "Red", roleId: "1", style: "primary" as const })) });
    return renderToStaticMarkup(<ButtonsPanel row={row} choices={{ roles: ROLES }} picked={null} onPick={nothing} onChange={nothing} />);
  };
  expect(panel(1)).not.toContain("Only one of these");
  expect(panel(2)).toMatch(/Only one of these.*aria-checked="false"/);
  expect(panel(2, true)).toMatch(/Only one of these.*aria-checked="true"/);
});
