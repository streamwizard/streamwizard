import { describe, expect, test } from "bun:test";
import {
  BUTTON_ACTIONS,
  CUSTOM_ID_MAX,
  WORKFLOW_BUTTON_NAME_MAX,
  birthdayButtonCustomId,
  buttonCustomId,
  isBirthdayButtonId,
  parseButtonCustomId,
  parseRoleButtonId,
  parseWorkflowButtonId,
  roleButtonCustomId,
  workflowButtonCustomId,
} from "./buttons";
import { validateMessage } from "./limits";
import { createMessage } from "./model";
import { planDiscordMessages } from "./plan";
import { builtMessageSchema, type ButtonDraft, type ElementDraft } from "./schema";
import { resolveMessage } from "./variables";

const embed = (title: string): ElementDraft => ({ type: "embed", title, description: "", color: 0, fields: [], footer: "" });
const banner: ElementDraft = { type: "banner", text: "Hi", image: null };
const link: ButtonDraft = { kind: "link", label: "Site", url: "https://streamwizard.org" };
const action: ButtonDraft = { kind: "action", label: "Link", action: "link_account", style: "primary" };
const ROLE_ID = "123456789012345678";
const role: ButtonDraft = { kind: "role", label: "Pings", roleId: ROLE_ID, style: "secondary" };
const workflow: ButtonDraft = { kind: "workflow", label: "Hydrate", name: "hydrate", style: "success" };
const row = (...buttons: ButtonDraft[]): ElementDraft => ({ type: "buttons", buttons });

const shape = (drafts: ElementDraft[]) =>
  planDiscordMessages(createMessage(drafts)).map((m) => {
    if (m.kind === "banner") return "banner";
    return m.kind === "embeds" ? `${m.embeds.length}e+${m.components.length}r` : `foldout+${m.components.length - 1}r`;
  });

describe("custom ids", () => {
  test("round trip, and other ids are left alone", () => {
    expect(parseButtonCustomId(buttonCustomId("link_account", "abc"))).toEqual({ action: "link_account" });
    expect(parseButtonCustomId("ticket:open")).toBeNull();
    expect(isBirthdayButtonId(birthdayButtonCustomId("abc"))).toBe(true);
    expect(parseButtonCustomId(birthdayButtonCustomId("abc"))).toBeNull();
    expect(["built:birthday", "built:link_account:abc", "built:birthday:abc:1"].some(isBirthdayButtonId)).toBe(false);
    expect(parseButtonCustomId("built")).toBeNull();
  });

  test("fit Discord's 100 characters with a uuid button id", () => {
    for (const { key } of BUTTON_ACTIONS) expect(buttonCustomId(key, crypto.randomUUID()).length).toBeLessThanOrEqual(100);
  });
});

describe("role button ids", () => {
  test("round trip, and stay apart from action buttons", () => {
    const customId = roleButtonCustomId("abc", ROLE_ID);
    expect(customId).toBe(`built:role:abc:${ROLE_ID}`);
    expect(parseRoleButtonId(customId)).toEqual({ buttonId: "abc", roleId: ROLE_ID });
    expect(parseButtonCustomId(customId)).toBeNull();
    expect(parseRoleButtonId(buttonCustomId("link_account", "abc"))).toBeNull();
  });

  test.each([
    "built:role",
    "built:role:abc",
    "built:role:abc:",
    `built:role::${ROLE_ID}`,
    "built:role:abc:admin",
    "built:role:abc:123",
    `built:role:abc:${ROLE_ID}0000`,
    `built:role:abc:${ROLE_ID}:1`,
    `built:role:abc: ${ROLE_ID}`,
    `Built:role:abc:${ROLE_ID}`,
    `role:abc:${ROLE_ID}`,
    `built:role:${"x".repeat(65)}:${ROLE_ID}`,
  ])("refuses %s", (customId) => {
    expect(parseRoleButtonId(customId)).toBeNull();
  });
});

describe("workflow button ids", () => {
  test("round trip, colons in the name included", () => {
    expect(workflowButtonCustomId("abc", "hydrate")).toBe("wf:abc:hydrate");
    expect(parseWorkflowButtonId("wf:abc:hydrate")).toEqual({ buttonId: "abc", name: "hydrate" });
    expect(parseWorkflowButtonId(workflowButtonCustomId("abc", "raid: go"))).toEqual({ buttonId: "abc", name: "raid: go" });
  });

  test.each([
    "wf",
    "wf:abc",
    "wf:abc:",
    "wf::hydrate",
    "wf:abc: hydrate",
    "wf:abc:hydrate ",
    "wf:abc:two\nlines",
    `wf:abc:${"x".repeat(WORKFLOW_BUTTON_NAME_MAX + 1)}`,
    "built:abc:hydrate",
    "wfx:abc:hydrate",
  ])("refuses %j", (customId) => {
    expect(parseWorkflowButtonId(customId)).toBeNull();
  });
});

test("the longest ids of every kind fit Discord's limit and read back", () => {
  const buttonId = "x".repeat(64);
  const roleButton = roleButtonCustomId(buttonId, "1".repeat(20));
  const workflowButton = workflowButtonCustomId(buttonId, "n".repeat(WORKFLOW_BUTTON_NAME_MAX));
  for (const customId of [roleButton, workflowButton]) expect(customId.length).toBeLessThanOrEqual(CUSTOM_ID_MAX);
  expect(parseRoleButtonId(roleButton)).not.toBeNull();
  expect(parseWorkflowButtonId(workflowButton)).not.toBeNull();
});

describe("planning buttons", () => {
  test("a row goes under the embeds before it, in the same message", () => {
    expect(shape([embed("a"), embed("b"), row(link)])).toEqual(["2e+1r"]);
  });

  test("with no embeds before it, a row is a message of its own", () => {
    expect(shape([row(link)])).toEqual(["0e+1r"]);
    expect(shape([embed("a"), banner, row(link)])).toEqual(["1e+0r", "banner", "0e+1r"]);
  });

  test("an embed after buttons starts a new message", () => {
    expect(shape([embed("a"), row(link), embed("b")])).toEqual(["1e+1r", "1e+0r"]);
  });

  test("rows stack up to five, then spill into the next message", () => {
    expect(shape([embed("a"), ...Array.from({ length: 6 }, () => row(link))])).toEqual(["1e+5r", "0e+1r"]);
  });

  test("link buttons carry a url, action buttons a custom id and a style", () => {
    const message = createMessage([row(link, action)]);
    const [planned] = planDiscordMessages(message);
    if (planned?.kind !== "embeds") throw new Error("expected a components message");
    const actionId = message.elements[0]!.type === "buttons" ? message.elements[0]!.buttons[1]!.id : "";
    expect(planned.components).toEqual([
      {
        type: 1,
        components: [
          { type: 2, style: 5, label: "Site", url: "https://streamwizard.org" },
          { type: 2, style: 1, label: "Link", custom_id: `built:link_account:${actionId}` },
        ],
      },
    ]);
  });
});

test("role and workflow buttons carry what a press needs", () => {
  const message = createMessage([row(role, workflow)]);
  const [planned] = planDiscordMessages(message);
  const element = message.elements[0]!;
  const [roleId, workflowId] = element.type === "buttons" ? element.buttons.map((button) => button.id) : [];
  expect(planned).toMatchObject({
    components: [
      {
        components: [
          { type: 2, style: 2, label: "Pings", custom_id: `built:role:${roleId}:${ROLE_ID}` },
          { type: 2, style: 3, label: "Hydrate", custom_id: `wf:${workflowId}:hydrate` },
        ],
      },
    ],
  });
});

describe("button rules", () => {
  const issuesOf = (...buttons: ButtonDraft[]) => validateMessage(createMessage([row(...buttons)])).map((issue) => issue.code);

  test("a good row passes, and buttons alone are a message", () => {
    expect(issuesOf(link, action)).toEqual([]);
  });

  test("empty rows, missing labels, bad addresses and unknown actions are flagged", () => {
    expect(issuesOf()).toEqual(["buttons_empty"]);
    expect(issuesOf({ ...link, label: " " })).toEqual(["button_incomplete"]);
    expect(issuesOf({ ...link, url: "streamwizard.org" })).toEqual(["button_incomplete"]);
    expect(issuesOf({ ...link, url: "javascript:alert(1)" })).toEqual(["button_incomplete"]);
    expect(issuesOf({ ...action, action: "launch_rocket" })).toEqual(["button_incomplete"]);
  });

  test("a role button needs a role, a workflow button a name that fits", () => {
    expect(issuesOf(role, workflow)).toEqual([]);
    expect(issuesOf({ ...role, roleId: "" })).toEqual(["button_incomplete"]);
    expect(issuesOf({ ...role, roleId: "everyone" })).toEqual(["button_incomplete"]);
    expect(issuesOf({ ...workflow, name: "" })).toEqual(["button_incomplete"]);
    expect(issuesOf({ ...workflow, name: "x".repeat(WORKFLOW_BUTTON_NAME_MAX + 1) })).toEqual(["button_incomplete"]);
  });

  test("six buttons in a row, or a label over 80 characters", () => {
    expect(issuesOf(link, link, link, link, link, link)).toEqual(["too_many_buttons"]);
    expect(issuesOf({ ...link, label: "x".repeat(81) })).toEqual(["too_long"]);
  });

  test("labels take placeholders, and the stored shape parses", () => {
    const message = createMessage([row({ ...link, label: "Join [server.name]" })]);
    expect(builtMessageSchema.safeParse(message).success).toBe(true);
    expect(validateMessage(message, { allowedVariables: [] }).map((i) => i.code)).toEqual(["unknown_variable"]);
    const resolved = resolveMessage(message, { "server.name": "Wizards" });
    expect(resolved.elements[0]).toMatchObject({ buttons: [{ label: "Join Wizards" }] });
  });
});
