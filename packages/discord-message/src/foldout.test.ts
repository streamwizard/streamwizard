import { describe, expect, test } from "bun:test";
import { countComponents } from "./components";
import { DISCORD_LIMITS, validateMessage } from "./limits";
import { createFoldoutItem, createMessage, moveById } from "./model";
import { planDiscordMessages, type PlannedMessage } from "./plan";
import { FOLDOUT_PRESET } from "./presets";
import { parseBuiltMessage, type ElementDraft, type FoldoutItemDraft } from "./schema";
import { resolveMessage } from "./variables";

const item = (patch: Partial<FoldoutItemDraft> = {}): FoldoutItemDraft => ({ label: "Question", description: "", text: "Answer", expanded: false, ...patch });
const foldout = (...items: FoldoutItemDraft[]): ElementDraft => ({ type: "foldout", items });
const embed: ElementDraft = { type: "embed", title: "Title", description: "", color: 0, fields: [], footer: "" };
const row = (count = 1): ElementDraft => ({
  type: "buttons",
  buttons: Array.from({ length: count }, () => ({ kind: "link" as const, label: "Site", url: "https://twitch.tv" })),
});

const plan = (...drafts: ElementDraft[]) => planDiscordMessages(createMessage(drafts));
const kinds = (planned: PlannedMessage[]) => planned.map((p) => (p.kind === "banner" ? p.kind : `${p.kind}:${p.elementIds.length}`));
const issues = (...items: FoldoutItemDraft[]) => validateMessage(createMessage([foldout(...items)]));

describe("planning", () => {
  test("a fold-out is a new-style message of its own", () => {
    const [planned] = plan(foldout(item({ label: "Rules", description: "Read this first", text: "**Be kind**", expanded: true }), item()));
    expect(planned).toMatchObject({ kind: "components" });
    expect(planned?.kind === "components" && planned.components).toEqual([
      {
        type: 24,
        items: [
          { label: "Rules", description: "Read this first", expanded: true, components: [{ type: 10, content: "**Be kind**" }] },
          // Discord refuses an empty description, so it isn't there at all.
          { label: "Question", components: [{ type: 10, content: "Answer" }] },
        ],
      },
    ]);
  });

  test("buttons right after it share its message, embeds never do", () => {
    expect(kinds(plan(embed, foldout(item()), row(), row(), embed, row()))).toEqual(["embeds:1", "components:3", "embeds:2"]);
    expect(kinds(plan(foldout(item()), foldout(item())))).toEqual(["components:1", "components:1"]);
  });

  test("rows go to the next message before Discord's 40 components are passed", () => {
    const planned = plan(foldout(...Array.from({ length: 10 }, () => item())), ...Array.from({ length: 6 }, () => row(5)));
    // Fold-out and ten texts are 11, each full row 6: four rows make 35.
    expect(kinds(planned)).toEqual(["components:5", "embeds:2"]);
    const [first] = planned;
    expect(first?.kind === "components" && countComponents(first.components)).toBe(35);
  });
});

describe("limits", () => {
  test("a good one passes, at Discord's limits too", () => {
    expect(issues(item())).toEqual([]);
    const full = item({ label: "x".repeat(100), description: "x".repeat(100), text: "x".repeat(400) });
    expect(issues(...Array.from({ length: 10 }, () => full))).toEqual([]);
  });

  test("each problem has a sentence an admin can act on", () => {
    expect(issues()).toMatchObject([{ code: "foldout_empty", message: "This fold-out has no parts. Add one or remove the fold-out." }]);
    expect(issues(...Array.from({ length: 11 }, () => item()))).toMatchObject([
      { code: "too_many_items", message: "This fold-out has 11 parts. Discord allows 10. Add a second fold-out for the rest." },
    ]);
    expect(issues(item({ label: "x".repeat(101) }))).toMatchObject([
      { code: "too_long", message: "Fold-out title is 101 characters. Discord allows 100." },
    ]);
    expect(issues(item({ description: "x".repeat(101) }))).toMatchObject([
      { code: "too_long", message: "Fold-out description is 101 characters. Discord allows 100." },
    ]);
    expect(issues(item({ text: "x".repeat(2000) }), item({ text: "x".repeat(2001) }))).toMatchObject([
      {
        code: "foldout_total_too_long",
        message: "The texts in this fold-out are 4001 characters together. Discord allows 4000. Add a second fold-out for the rest.",
      },
    ]);
  });

  test("a part without a title or without text is flagged once", () => {
    expect(issues(item({ label: " " }), item({ text: "" })).map((issue) => issue.code)).toEqual(["item_incomplete"]);
  });

  test("the issue points at the fold-out, and unknown placeholders are found in every text", () => {
    const message = createMessage([embed, foldout(item({ label: "[a.b]", description: "[c.d]", text: "[e.f] [server.name]" }))]);
    const found = validateMessage(message, { allowedVariables: ["server.name"] });
    expect(found.map((issue) => issue.message.split(" ")[0])).toEqual(["[a.b]", "[c.d]", "[e.f]"]);
    expect(new Set(found.map((issue) => issue.elementId))).toEqual(new Set([message.elements[1]!.id]));
  });

  test("the numbers are Discord's", () => {
    expect(DISCORD_LIMITS).toMatchObject({ foldoutItems: 10, foldoutLabel: 100, componentsPerMessage: 40, componentsTotalCharacters: 4000 });
  });
});

test("placeholders fill in, without escape marks where Discord shows plain text", () => {
  const message = createMessage([foldout(item({ label: "[server.name]", description: "[server.name]", text: "[server.name]" }))]);
  expect(resolveMessage(message, { "server.name": "\\*\\*Bold\\*\\*" }).elements[0]).toMatchObject({
    items: [{ label: "**Bold**", description: "**Bold**", text: "\\*\\*Bold\\*\\*" }],
  });
  expect(resolveMessage(message, { "server.name": "my\\_server ¯\\\\\\_(ツ)" }).elements[0]).toMatchObject({
    items: [{ label: "my_server ¯\\_(ツ)", text: "my\\_server ¯\\\\\\_(ツ)" }],
  });
});

test("every part gets its own id, and moves by it", () => {
  const blank = createFoldoutItem();
  expect(blank).toEqual({ id: blank.id, label: "", description: "", text: "", expanded: false });

  const items = ["a", "b", "c"].map((label) => createFoldoutItem(item({ label })));
  const [a, , c] = items;
  const labels = (list: typeof items) => list.map((one) => one.label).join("");
  expect(new Set(items.map((one) => one.id)).size).toBe(3);
  expect(labels(moveById(items, a!.id, c!.id))).toBe("bca");
  expect(labels(moveById(items, c!.id, a!.id))).toBe("cab");
  expect(moveById(items, "gone", a!.id)).toBe(items);
  expect(labels(items)).toBe("abc");
});

test("the stored shape survives JSON, and a part without a text is refused", () => {
  const message = createMessage([FOLDOUT_PRESET.draft]);
  expect(parseBuiltMessage(JSON.parse(JSON.stringify(message)))).toEqual(message);
  const [element] = message.elements;
  expect(parseBuiltMessage({ ...message, elements: [{ ...element, items: [{ id: "a", label: "x", description: "", expanded: false }] }] })).toBeNull();
});
