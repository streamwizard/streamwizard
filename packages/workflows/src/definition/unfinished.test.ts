import { describe, expect, test } from "bun:test";
import { getStep } from "../catalog/registry";
import { AUTOMOD_CATEGORIES } from "../catalog/twitch-automod";
import type { ConditionLeaf } from "../conditions/evaluate";
import { definitionWithTrigger, insertStep } from "./edit";
import { validateDefinition } from "./validate";

/** Steps with a setting that can never work get their red dot, with a message that says what to do. */

const LIMITS = { maxSteps: 20 };
const PLAYER = "0f6b7a52-3c1d-4e8f-9a2b-6c5d4e3f2a1b";

function messages(type: string, config: Record<string, unknown>): string[] {
  const { definition } = insertStep(definitionWithTrigger("twitch.raid"), { from: "trigger", kind: "next" }, type, config);
  return validateDefinition(definition, LIMITS).issues.map((issue) => issue.message);
}

describe("unfinished settings", () => {
  test("picking the winner needs a winner; locking and cancelling don't", () => {
    const label = "Lock, pick a winner or cancel a prediction";
    expect(messages("twitch.end_prediction", { action: "resolve", winner: " " })).toEqual([`"${label}": Fill in the winner: the outcome's name or its number.`]);
    expect(messages("twitch.end_prediction", { action: "resolve", winner: "1" })).toEqual([]);
    expect(messages("twitch.end_prediction", { action: "lock" })).toEqual([]);
    expect(messages("twitch.end_prediction", { action: "cancel", winner: "" })).toEqual([]);
  });

  test("a blocked term needs two characters; a value counts as filled in", () => {
    const short = ['"Add or remove a blocked term": A blocked term needs at least 2 characters.'];
    expect(messages("twitch.blocked_term", { term: "" })).toEqual(short);
    expect(messages("twitch.blocked_term", { term: " a " })).toEqual(short);
    expect(messages("twitch.blocked_term", { term: "ab" })).toEqual([]);
    expect(messages("twitch.blocked_term", { term: "{{ event.from.name }}" })).toEqual([]);
  });

  test("an overlay message needs a text or a picture", () => {
    const show = (config: Record<string, unknown>) => messages("overlay.show_message", { overlayItemId: PLAYER, ...config });
    expect(show({ text: " ", imageUrl: "" })).toEqual(['"Show text or an image in my overlay": Write a text or pick a picture.']);
    expect(show({ text: "Hi" })).toEqual([]);
    expect(show({ imageUrl: "https://cdn.example/cat.png" })).toEqual([]);
  });

  test("each wrong setting is named, with what's wrong", () => {
    const chat = (message: string) => messages("twitch.send_chat", { message });
    expect(chat("")).toEqual(['"Send chat message": Fill in "Message".']);
    expect(chat("a".repeat(501))).toEqual(['"Send chat message": "Message" is too long: 500 characters at most.']);
    expect(messages("twitch.shoutout", {})).toEqual(['"Give a shoutout": Pick something for "Who".']);
    const slow = (slowSeconds: number) => messages("twitch.chat_mode", { mode: "slow", slowSeconds });
    expect([...slow(1), ...slow(500)]).toEqual([
      '"Change a chat mode": "Seconds between messages" must be 3 or more.',
      '"Change a chat mode": "Seconds between messages" can be 120 at most.',
    ]);
    expect(messages("twitch.warn", { userId: "1".repeat(201) })).toEqual(['"Warn a chatter": "Who" is too long: 200 characters at most.', '"Warn a chatter": Fill in "Reason".']);
    expect(messages("flow.condition", { when: { all: [] } })).toEqual(['"Only if": Add a check under "Continue down Yes when".']);
    expect(messages("flow.wait_for", { event: "stream.chat_message", command: "yes" })).toEqual(['"Wait for something": A command is ! and a word, like !yes.']);
  });

  test("a level per category needs every level picked", () => {
    const levels = Object.fromEntries(AUTOMOD_CATEGORIES.map((c) => [`cat_${c.key}`, "2"]));
    expect(messages("twitch.automod_level", { mode: "categories", ...levels })).toEqual([]);
    const { cat_swearing: _left, ...rest } = levels;
    expect(messages("twitch.automod_level", { mode: "categories", ...rest })).toEqual(['"Change the AutoMod level": Pick a level for Swearing.']);
    expect(messages("twitch.automod_level", { mode: "overall" })).toEqual([]);
  });

  test("a step that needs another trigger says which", () => {
    expect(messages("twitch.redemption_status", {})).toEqual(['"Complete or refund the redemption": Only works when "Someone redeems a reward" starts the workflow.']);
  });
});

describe("unfinished checks", () => {
  const NAME = "event.from.name";
  const onlyIf = (leaf: ConditionLeaf) => messages("flow.condition", { when: { all: [leaf] } });
  const unfinished = (label: string) => [`"${label}" has a check with nothing to compare with. Fill it in, or pick "is empty" or "has a value".`];

  test("a check needs something to compare with, unless it asks about the value itself", () => {
    for (const op of ["eq", "neq", "contains", "not_contains", "starts_with", "ends_with"] as const) {
      expect([op, ...onlyIf({ field: NAME, op, value: "" })]).toEqual([op, ...unfinished("Only if")]);
      expect([op, ...onlyIf({ field: NAME, op, value: "a" })]).toEqual([op]);
    }
    for (const op of ["in", "not_in"] as const) {
      expect([op, ...onlyIf({ field: NAME, op, value: [] })]).toEqual([op, ...unfinished("Only if")]);
      expect([op, ...onlyIf({ field: NAME, op, value: ["a"] })]).toEqual([op]);
    }
    expect(onlyIf({ field: "event.viewers", op: "gte" })).toEqual(unfinished("Only if"));
    for (const op of ["exists", "not_exists"] as const) expect(onlyIf({ field: NAME, op })).toEqual([]);
  });

  test("0 and No are filled in", () => {
    expect(onlyIf({ field: "event.viewers", op: "eq", value: 0 })).toEqual([]);
    const { definition } = insertStep(definitionWithTrigger("twitch.subscribe"), { from: "trigger", kind: "next" }, "flow.condition", {
      when: { all: [{ field: "event.isGift", op: "eq", value: false }] },
    });
    expect(validateDefinition(definition, LIMITS).issues).toEqual([]);
  });

  test("an empty value that is one of the choices is filled in: a sub tier can be Not subscribed", () => {
    const lookup = insertStep(definitionWithTrigger("twitch.raid"), { from: "trigger", kind: "next" }, "twitch.lookup_viewer", { userId: "{{ event.from.id }}" });
    const tierIs = (op: ConditionLeaf["op"]) => {
      const when = { all: [{ field: `steps.${lookup.nodeId}.subTier`, op, value: "" }] };
      return validateDefinition(insertStep(lookup.definition, { from: lookup.nodeId, kind: "next" }, "flow.condition", { when }).definition, LIMITS).ok;
    };
    expect(tierIs("eq")).toBe(true);
    expect(tierIs("neq")).toBe(true);
    expect(tierIs("contains")).toBe(false);
  });

  test("paths, groups and a trigger's filter are checked too", () => {
    const blank: ConditionLeaf = { field: NAME, op: "contains", value: "" };
    const full: ConditionLeaf = { field: NAME, op: "contains", value: "a" };
    const paths = [{ id: "p1", name: "One", when: { any: [{ all: [full] }, { all: [full, blank] }] } }];
    expect(messages("flow.choose_path", { paths })).toEqual(unfinished("Choose a path"));
    expect(validateDefinition(definitionWithTrigger("twitch.raid", { filter: blank }), LIMITS).ok).toBe(false);
  });

  test("a half-filled check still reads as a condition, so the card and the preview can show the step", () => {
    expect(getStep("flow.condition")?.config.safeParse({ when: { all: [{ field: NAME, op: "eq", value: "" }] } }).success).toBe(true);
  });

  test("a step of a product the owner doesn't have is refused, unless that isn't checked", () => {
    const def = insertStep(definitionWithTrigger("twitch.raid"), { from: "trigger", kind: "next" }, "obs.switch_scene", { scene: "BRB" }).definition;
    const codes = (products?: string[]) => validateDefinition(def, { maxSteps: 20, products }).issues.map((issue) => issue.message);
    expect(codes([])).toEqual(['"Switch scene": This step comes with Cloud OBS.']);
    expect([...codes(["cloud_obs"]), ...codes()]).toEqual([]);
  });
});
