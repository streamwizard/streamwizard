import { describe, expect, test } from "bun:test";
import { NEUTRAL_EVENT_TYPES, NeutralEventSchema } from "../events/types";
import { resolveTemplate } from "../variables/resolve";
import { getStep, listSteps, triggersForEvent } from "./registry";

const all = listSteps({ includeHidden: true });

describe("step catalog", () => {
  test("type keys are unique and prefixed with their provider", () => {
    expect(new Set(all.map((s) => s.type)).size).toBe(all.length);
    for (const step of all) expect(step.type.startsWith(`${step.provider}.`)).toBe(true);
  });

  test("every panel field is a key of the step's config", () => {
    for (const step of all) {
      const shape = (step.config as unknown as { shape: Record<string, unknown> }).shape;
      for (const field of step.fields) expect(Object.keys(shape)).toContain(field.key);
      if (step.kind === "action") for (const key of step.overlayItemKeys ?? []) expect(Object.keys(shape)).toContain(key);
    }
  });

  test("every trigger's sample is a valid event of its type, and every output resolves on it", () => {
    for (const trigger of listSteps({ kind: "trigger" })) {
      if (trigger.kind !== "trigger") continue;
      const sample = NeutralEventSchema.parse(trigger.sample);
      expect(sample.type).toBe(trigger.event);
      for (const output of trigger.outputs) {
        expect(() => resolveTemplate(`{{ event.${output.key} }}`, { event: sample.data })).not.toThrow();
      }
    }
  });

  test("every neutral event has a trigger", () => {
    for (const type of NEUTRAL_EVENT_TYPES) expect(triggersForEvent(type).length).toBeGreaterThan(0);
  });

  test("hidden steps stay out of the picker but resolve by type", () => {
    expect(listSteps().some((s) => s.type === "flow.noop")).toBe(false);
    expect(getStep("flow.noop")?.kind).toBe("action");
    expect(getStep("nope.nope")).toBeUndefined();
  });
});

test("a person is named as a noun, so the Who picker's \"The …\" reads right", () => {
  for (const step of listSteps({ includeHidden: true })) {
    const outputs = "outputs" in step ? (step.outputs ?? []) : [];
    for (const output of outputs) if (output.person) expect(output.person.toLowerCase().startsWith("the ")).toBe(false);
  }
});
