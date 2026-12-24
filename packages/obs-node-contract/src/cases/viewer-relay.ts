import type { CoreMessage, RelayMessage } from "../viewer-relay";

// One of each message, for the tests of both sides: the side that sends it has
// to be able to make it, the other has to take it unchanged.

export const RELAY_MESSAGE_CASES: RelayMessage[] = [
  { type: "sw-ready", version: 1 },
  { type: "viewer-expired" },
  { type: "audio-state", blocked: true },
  { type: "pipelineStatusUpdate", video: true, audio: false },
  { type: "clientRoleUpdate", role: "controller" },
];

export const CORE_MESSAGE_CASES: CoreMessage[] = [
  { type: "setMute", value: true },
  { type: "setVolume", value: 0.5 },
  { type: "pipelineControl", pipeline: "audio", enabled: false },
  { type: "setScaleLocally", value: false },
];
