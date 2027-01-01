import { describe, expect, test } from "bun:test";
import { BUTTON_ACTIONS, type MessageButton } from "@repo/discord-message";
import { NEW_BUTTON_LABEL, offeredActions, offeredKinds, withKind } from "./button-kinds";

const kinds = (...args: Parameters<typeof offeredKinds>) => offeredKinds(...args).map(({ kind }) => kind);
const link: MessageButton = { id: "b", kind: "link", label: "Site", url: "https://twitch.tv" };
const role: MessageButton = { id: "b", kind: "role", label: "Pings", roleId: "123456789012345678", style: "danger" };

describe("what the form offers", () => {
  test("links and every action when the app says nothing", () => {
    expect(kinds({}, "link")).toEqual(["link", "action"]);
    expect(offeredActions({}).map((action) => action.key)).toEqual(BUTTON_ACTIONS.map((action) => action.key));
  });

  test("roles and workflows only when the app passes them", () => {
    expect(kinds({ roles: [{ id: "1", name: "Pings" }] }, "link")).toEqual(["link", "action", "role"]);
    expect(kinds({ actions: [], roles: [], workflows: [] }, "link")).toEqual(["link", "role", "workflow"]);
    expect(kinds({ actions: [] }, "link")).toEqual(["link"]);
    expect(kinds({ actions: [], birthdays: true }, "link")).toEqual(["link", "birthday"]);
  });

  test("only the actions the app names", () => {
    expect(offeredActions({ actions: ["create_ticket"] }).map((action) => action.key)).toEqual(["create_ticket"]);
  });

  test("a stored button keeps its kind in view", () => {
    expect(kinds({}, "workflow")).toEqual(["link", "action", "workflow"]);
  });
});

describe("changing the kind", () => {
  test("keeps the id, the label and the colour, and drops the rest", () => {
    expect(withKind(role, "workflow", {})).toEqual({ id: "b", kind: "workflow", label: "Pings", name: "", style: "danger" });
    expect(withKind(role, "link", {})).toEqual({ id: "b", kind: "link", label: "Pings", url: "" });
    expect(withKind(link, "role", {})).toEqual({ id: "b", kind: "role", label: "Site", roleId: "", style: "primary" });
    expect(withKind(role, "role", {})).toBe(role);
    expect(withKind(role, "birthday", {})).toEqual({ id: "b", kind: "birthday", label: "Pings", style: "danger" });
    expect(withKind({ ...link, label: NEW_BUTTON_LABEL }, "birthday", {})).toMatchObject({ label: "Add my birthday" });
  });

  test("starts on the first action the app offers, and names a button nobody named", () => {
    const [, ticket] = BUTTON_ACTIONS;
    expect(withKind({ ...link, label: NEW_BUTTON_LABEL }, "action", { actions: [ticket.key] })).toMatchObject({ action: ticket.key, label: ticket.defaultLabel });
    expect(withKind(link, "action", {})).toMatchObject({ action: BUTTON_ACTIONS[0].key, label: "Site" });
  });
});
