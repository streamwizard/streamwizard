import { expect, test } from "bun:test";
import { type ObsFlowInput, type ObsFlowState, deriveObsFlowState } from "./obs-flow-state";

const IDLE: ObsFlowInput = {
  containerStatus: "stopped",
  launching: false,
  togglingContainer: false,
  obsStatus: "closed",
  obsHasTimedOut: false,
  obsIsAutoRetrying: false,
  stopReason: null,
  transition: null,
};

/** The states that are on, so a row lists all it expects and nothing else. */
const on = (state: ObsFlowState) => Object.entries(state).flatMap(([name, value]) => (value ? [name] : []));

test.each([
  ["stopped", {}, ["stripIsOffline"]],
  ["crashed", { stopReason: "crashed" }, ["stripIsOffline", "crashed"]],
  ["not looked up yet", { containerStatus: "unknown" }, []],
  ["launching", { launching: true }, ["isProvisioning", "inLaunchFlow"]],
  ["starting from here", { togglingContainer: true }, ["isProvisioning", "inLaunchFlow"]],
  ["stopping from here", { containerStatus: "running", togglingContainer: true, obsStatus: "open" }, []],
  ["dialing OBS", { containerStatus: "running", obsStatus: "connecting" }, ["isBooting", "inLaunchFlow"]],
  ["between two tries", { containerStatus: "running", obsIsAutoRetrying: true }, ["isBooting", "inLaunchFlow"]],
  ["out of tries", { containerStatus: "running", obsHasTimedOut: true }, ["hasTimedOut", "stripIsOffline"]],
  ["connected", { containerStatus: "running", obsStatus: "open" }, []],
  ["connection dropped", { containerStatus: "running" }, []],
  ["starting elsewhere", { transition: "starting" }, ["stripIsOffline", "externalStarting"]],
  ["stopping elsewhere", { containerStatus: "running", transition: "stopping" }, ["isStopping"]],
] satisfies [string, Partial<ObsFlowInput>, (keyof ObsFlowState)[]][])("%s", (_name, input, expected) => {
  expect(on(deriveObsFlowState({ ...IDLE, ...input })).sort()).toEqual([...expected].sort());
});
