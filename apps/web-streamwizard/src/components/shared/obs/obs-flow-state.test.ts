import { expect, test } from "bun:test";
import { type ObsFlowInput, type ObsFlowState, deriveObsFlowState } from "./obs-flow-state";

const IDLE: ObsFlowInput = {
  containerStatus: "stopped",
  launching: false,
  togglingContainer: false,
  obsStatus: "closed",
  obsHasTimedOut: false,
  obsIsAutoRetrying: false,
  justStarted: false,
  loadingAddress: false,
  stopReason: null,
  transition: null,
};

const RUNNING = { containerStatus: "running" } as const;

/** The states that are on, so a row lists all it expects and nothing else. */
const on = (state: ObsFlowState) => Object.entries(state).flatMap(([name, value]) => (value ? [name] : []));

test.each([
  ["stopped", {}, ["stripIsOffline"]],
  ["crashed", { stopReason: "crashed" }, ["stripIsOffline", "crashed"]],
  ["not looked up yet", { containerStatus: "unknown" }, []],
  ["launching", { launching: true }, ["isProvisioning", "inLaunchFlow"]],
  ["starting from here", { togglingContainer: true }, ["isProvisioning", "inLaunchFlow"]],
  ["stopping from here", { ...RUNNING, togglingContainer: true, obsStatus: "open" }, []],
  ["dialing after a start", { ...RUNNING, justStarted: true, obsStatus: "connecting" }, ["isBooting", "inLaunchFlow"]],
  ["between two tries after a start", { ...RUNNING, justStarted: true, obsIsAutoRetrying: true }, ["isBooting", "inLaunchFlow"]],
  ["dialing a box that already ran", { ...RUNNING, obsStatus: "connecting" }, ["isReconnecting"]],
  ["between two tries to a box that already ran", { ...RUNNING, obsIsAutoRetrying: true }, ["isReconnecting"]],
  ["fetching where to dial", { ...RUNNING, loadingAddress: true }, ["isReconnecting"]],
  ["out of tries", { ...RUNNING, obsHasTimedOut: true }, ["hasTimedOut", "stripIsOffline"]],
  ["connected", { ...RUNNING, obsStatus: "open" }, []],
  ["connection dropped", RUNNING, ["connectionLost"]],
  ["starting elsewhere", { transition: "starting" }, ["stripIsOffline", "externalStarting"]],
  ["stopping elsewhere", { ...RUNNING, transition: "stopping" }, ["isStopping"]],
] satisfies [string, Partial<ObsFlowInput>, (keyof ObsFlowState)[]][])("%s", (_name, input, expected) => {
  expect(on(deriveObsFlowState({ ...IDLE, ...input })).sort()).toEqual([...expected].sort());
});
