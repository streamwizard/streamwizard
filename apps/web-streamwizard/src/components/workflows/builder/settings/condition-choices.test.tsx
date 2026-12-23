import { afterEach, describe, expect, test } from "bun:test";
import type { ConditionLeaf } from "@repo/workflows/conditions/evaluate";
import { definitionWithTrigger, insertStep } from "@repo/workflows/definition/edit";
import { listVariables } from "@repo/workflows/definition/variables";
import { renderToStaticMarkup } from "react-dom/server";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";
import { asChoice, choicesForOp, pickedValues } from "./condition-choices";
import { ConditionField } from "./condition-field";

const TIERS = [
  { value: "", label: "Not subscribed" },
  { value: "1", label: "Tier 1" },
  { value: "2", label: "Tier 2" },
  { value: "3", label: "Tier 3" },
];

// Rendering on the server reads the store's initial state.
const initial = useWorkflowBuilderStore.getInitialState();
const { definition, selectedId } = initial;
afterEach(() => {
  Object.assign(initial, { definition, selectedId });
});

const START = { from: "trigger", kind: "next" } as const;

/** What the panel draws for one check on a new sub's tier. */
function draw(check: Omit<ConditionLeaf, "field">): string {
  const step = insertStep(definitionWithTrigger("twitch.subscribe"), START, "flow.condition", {});
  Object.assign(initial, { definition: step.definition, selectedId: step.nodeId });
  return renderToStaticMarkup(<ConditionField value={{ all: [{ field: "event.tier", ...check }] }} onChange={() => {}} />);
}

describe("a check on a sub tier", () => {
  test("is picked from the tiers, also for one of and none of", () => {
    for (const html of [draw({ op: "eq", value: "2" }), draw({ op: "neq", value: "2" }), draw({ op: "in", value: ["2"] }), draw({ op: "not_in", value: ["2"] })]) {
      expect(html).toContain("Tier 2");
      expect(html).not.toContain("<input");
    }
  });

  test("text typed before there was a list stays in sight and says it isn't in it", () => {
    expect(draw({ op: "eq", value: "Tier 2" })).toContain("&quot;Tier 2&quot; (not in the list)");
    const list = draw({ op: "in", value: ["Tier 2", "3"] });
    expect(list).toContain("&quot;Tier 2&quot; (not in the list)");
    expect(list).toContain("Tier 3");
    expect(draw({ op: "contains", value: "Tier 2" })).toContain('value="Tier 2"');
  });
});

describe("what a check has picked", () => {
  test("a stored value is the choice it matches when the workflow runs", () => {
    expect(asChoice(2, TIERS)).toEqual({ value: "2", label: "Tier 2" });
    expect(asChoice("friday", [{ value: "Friday", label: "Friday" }]).value).toBe("Friday");
  });

  test("an empty text is nothing yet, unless it's a choice", () => {
    expect(pickedValues("", TIERS)).toEqual([""]);
    expect(pickedValues("", TIERS.slice(1))).toEqual([]);
    expect(pickedValues(undefined, TIERS)).toEqual([]);
  });

  test("goes along to another way to compare", () => {
    expect(choicesForOp("2", "in", TIERS)).toEqual(["2"]);
    expect(choicesForOp("", "not_in", TIERS)).toEqual([""]);
    expect(choicesForOp(["2", "Tier 9"], "not_in", TIERS)).toEqual(["2", "Tier 9"]);
    expect(choicesForOp(["2"], "neq", TIERS)).toBe("2");
    expect(choicesForOp(["1", "2"], "eq", TIERS)).toBeUndefined();
    expect(choicesForOp("2", "exists", TIERS)).toBeUndefined();
  });
});

test("the sub tier of a looked up viewer, a weekday and the stream's language have choices too", () => {
  const lookup = insertStep(definitionWithTrigger("flow.schedule"), START, "twitch.lookup_viewer", {});
  const stream = insertStep(lookup.definition, { from: lookup.nodeId, kind: "next" }, "twitch.stream_now", {});
  const values = listVariables(stream.definition);
  const choices = (path: string) => values.find((v) => v.path === path)?.options?.map((o) => o.label) ?? [];
  expect(choices(`steps.${lookup.nodeId}.subTier`)).toEqual(TIERS.map((t) => t.label));
  expect(choices("event.weekday")[0]).toBe("Monday");
  expect(choices("global.weekday")).toHaveLength(7);
  expect(choices(`steps.${stream.nodeId}.language`)).toContain("English");
  expect(choices(`steps.${stream.nodeId}.language`)).not.toContain("Keep as is");
});
