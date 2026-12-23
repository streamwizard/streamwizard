import { afterAll, beforeAll, expect, mock, spyOn, test } from "bun:test";
import type { NodeObsInstance } from "@repo/supabase/queries/obs-nodes/instances";
import { type InstanceLookup, lookUpInstance, missedLifecycleEvent, trackedInstanceState } from "./instance-lookup";

const MINE = "4a1f0c2e-8b7d-4c3a-9e5f-1d2c3b4a5e6f";
const OTHER = "9b8a7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
const NOW = () => new Date("2026-01-01T00:00:00.000Z");

const instance = (status: string, id = MINE) => ({ id, status }) as NodeObsInstance;
const found = (status: string, id = MINE): InstanceLookup => ({ state: "found", instance: instance(status, id) });

let answer: () => Promise<{ data: NodeObsInstance | null; error: string | null }>;
beforeAll(async () => {
  spyOn(await import("@/actions/obs/nodes"), "getMyLatestInstanceAction").mockImplementation(() => answer());
});
afterAll(() => {
  mock.restore();
});

test("tells an instance, no instance and a failed lookup apart", async () => {
  answer = async () => ({ data: instance("running"), error: null });
  expect(await lookUpInstance()).toEqual(found("running"));
  answer = async () => ({ data: null, error: null });
  expect(await lookUpInstance()).toEqual({ state: "none" });
  answer = async () => ({ data: null, error: "Unauthenticated" });
  expect(await lookUpInstance()).toEqual({ state: "failed" });
  answer = () => Promise.reject(new TypeError("Failed to fetch"));
  expect(await lookUpInstance()).toEqual({ state: "failed" });
});

test.each([
  ["running", found("running"), "running"],
  ["a clean stop", found("stopped"), "stopped"],
  ["a crash", found("error"), "crashed"],
  ["still coming up", found("creating"), "unknown"],
  ["removed", { state: "none" }, "stopped"],
  ["replaced by another instance", found("running", OTHER), "stopped"],
  ["replaced by one that crashed", found("error", OTHER), "stopped"],
  ["a failed lookup", { state: "failed" }, "unknown"],
] satisfies [string, InstanceLookup, string][])("reads %s", (_name, lookup, expected) => {
  expect(trackedInstanceState(lookup, MINE)).toBe(expected as ReturnType<typeof trackedInstanceState>);
});

test.each([
  ["a crash", true, found("error"), "error"],
  ["a stop", true, found("stopped"), "stopped"],
  ["a start from another device", false, found("running"), "started"],
  ["nothing: still running", true, found("running"), null],
  ["nothing: still stopped", false, found("stopped"), null],
  ["nothing: the lookup failed", true, { state: "failed" }, null],
] satisfies [string, boolean, InstanceLookup, string | null][])("finds %s that was missed", (_name, running, lookup, action) => {
  expect(missedLifecycleEvent({ instanceId: MINE, running }, lookup, NOW)).toEqual(
    action === null ? null : ({ instanceId: MINE, action, at: "2026-01-01T00:00:00.000Z" } as never),
  );
});
