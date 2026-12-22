import { expect, test } from "bun:test";
import { getStep } from "../catalog/registry";
import { definitionWithTrigger, insertStep } from "./edit";
import { startInTimeZone } from "./time-zone";

const ZONE = "Europe/Amsterdam";

test("a new step's schedule starts in the given timezone and keeps its days, time and other settings", () => {
  const { definition, nodeId } = insertStep(definitionWithTrigger("twitch.raid"), { from: "trigger", kind: "next" }, "twitch.schedule_stream");
  const config = startInTimeZone(definition, nodeId, ZONE).nodes.find((n) => n.id === nodeId)?.config;
  expect(config).toEqual({ when: { days: [1], time: "20:00", timeZone: ZONE }, minutes: 120, recurring: false });
});

test("a schedule trigger made with its starting settings gets it too, and one without a schedule stays empty", () => {
  const filled = startInTimeZone(definitionWithTrigger("flow.schedule", getStep("flow.schedule")?.initialConfig), "trigger", ZONE);
  expect(filled.nodes[0]?.config).toEqual({ schedule: { days: [1, 2, 3, 4, 5], time: "20:00", timeZone: ZONE } });
  expect(startInTimeZone(definitionWithTrigger("flow.schedule", {}), "trigger", ZONE).nodes[0]?.config).toEqual({});
});

test("the other steps, with the schedules saved in them, stay as they are", () => {
  const saved = { schedule: { days: [1], time: "20:00", timeZone: "UTC" } };
  const { definition, nodeId } = insertStep(definitionWithTrigger("flow.schedule", saved), { from: "trigger", kind: "next" }, "twitch.schedule_stream");
  expect(startInTimeZone(definition, nodeId, ZONE).nodes[0]?.config).toEqual(saved);
  // The catalog's own starting settings aren't changed for the next workflow.
  expect(getStep("twitch.schedule_stream")?.initialConfig).toMatchObject({ when: { timeZone: "UTC" } });
});
