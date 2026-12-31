import { expect, test } from "bun:test";
import { getStep } from "../catalog/registry";
import { resolveTemplate } from "../variables/resolve";
import { definitionWithTrigger, insertStep, setTrigger } from "./edit";
import { readDefinition } from "./migrate";
import type { WorkflowDefinition } from "./schema";
import { startInTimeZone, workflowTimeZone } from "./time-zone";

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

test("a workflow goes by its schedule's timezone, else its own, else UTC", () => {
  const raid = definitionWithTrigger("twitch.raid");
  expect(workflowTimeZone(raid)).toBe("UTC");
  expect(workflowTimeZone({ ...raid, timeZone: ZONE })).toBe(ZONE);
  const schedule = definitionWithTrigger("flow.schedule", { schedule: { days: [1], time: "20:00", timeZone: "Asia/Tokyo" } });
  expect(workflowTimeZone({ ...schedule, timeZone: ZONE })).toBe("Asia/Tokyo");
});

test("a step with a schedule doesn't change the timezone of the workflow it is in", () => {
  const planned = { when: { days: [1], time: "20:00", timeZone: "Asia/Tokyo" }, minutes: 120, recurring: false };
  const withStep = (def: WorkflowDefinition) => insertStep(def, { from: "trigger", kind: "next" }, "twitch.schedule_stream", planned).definition;
  const raid = withStep(definitionWithTrigger("twitch.raid"));
  expect(workflowTimeZone({ ...raid, timeZone: ZONE })).toBe(ZONE);
  // Also when the step comes first in the list.
  expect(workflowTimeZone({ ...raid, nodes: [...raid.nodes].reverse(), timeZone: ZONE })).toBe(ZONE);
  const schedule = definitionWithTrigger("flow.schedule", { schedule: { days: [1], time: "20:00", timeZone: ZONE } });
  const both = withStep(schedule);
  expect(workflowTimeZone({ ...both, nodes: [...both.nodes].reverse(), timeZone: "America/New_York" })).toBe(ZONE);
  // Saved before a workflow had a timezone of its own.
  expect(workflowTimeZone(raid)).toBe("Asia/Tokyo");
});

test("its own timezone stays when it is edited and stored, and one that doesn't exist is refused", () => {
  const def = { ...definitionWithTrigger("twitch.raid"), timeZone: ZONE };
  expect(readDefinition(setTrigger(insertStep(def, { from: "trigger", kind: "next" }, "flow.condition").definition, "twitch.follow")).timeZone).toBe(ZONE);
  expect(() => readDefinition({ ...def, timeZone: "Mars/Base" })).toThrow();
});

test("the built-in time and date read the scope's timezone", () => {
  const now = () => new Date("2026-12-22T23:30:00Z");
  expect(resolveTemplate("{{ global.weekday }} {{ global.time }}", { event: {}, timeZone: ZONE }, { now })).toBe("Wednesday 00:30");
  expect(resolveTemplate("{{ global.weekday }} {{ global.time }}", { event: {} }, { now })).toBe("Tuesday 23:30");
});
