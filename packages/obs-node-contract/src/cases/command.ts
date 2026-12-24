import type { ObsCommand, ObsCommandBody, ObsCommandResult } from "../command";

// What a node does with a command batch, for the tests of both sides. The node
// runs each case against a fake OBS; rest-api and @repo/obs-command send it to a
// fake node that answers with these results. A rule that changes here breaks
// both until both follow it.

export interface FakeScene {
  uuid: string;
  name: string;
}

export const LIVE: FakeScene = { uuid: "10000000-0000-4000-8000-000000000001", name: "Live" };
export const BRB: FakeScene = { uuid: "10000000-0000-4000-8000-000000000004", name: "BRB" };
export const CHATTING: FakeScene = { uuid: "10000000-0000-4000-8000-000000000009", name: "Chatting" };

export interface CommandCase {
  name: string;
  /** What OBS shows when the batch arrives. */
  onAir: FakeScene;
  body: ObsCommandBody;
  results: ObsCommandResult[];
  /** What OBS shows afterwards. */
  onAirAfter: FakeScene;
}

const switchTo = (scene: FakeScene, ...from: FakeScene[]): ObsCommand => ({
  request: "SetCurrentProgramScene",
  params: { sceneUuid: scene.uuid },
  ...(from.length > 0 ? { only_if_scene_in: from.map((s) => s.uuid) } : {}),
});

export const COMMAND_CASES: CommandCase[] = [
  {
    name: "a switch without a condition always runs",
    onAir: CHATTING,
    body: { commands: [switchTo(LIVE)] },
    results: [{ ok: true, response: {} }],
    onAirAfter: LIVE,
  },
  {
    name: "a switch runs while its scene is on air",
    onAir: BRB,
    body: { commands: [switchTo(LIVE, BRB)], budget_ms: 4_000 },
    results: [{ ok: true, response: {} }],
    onAirAfter: LIVE,
  },
  {
    name: "one of several scenes on air is enough",
    onAir: BRB,
    body: { commands: [switchTo(LIVE, CHATTING, BRB)], budget_ms: 4_000 },
    results: [{ ok: true, response: {} }],
    onAirAfter: LIVE,
  },
  {
    name: "a switch is refused while another scene is on air",
    onAir: CHATTING,
    body: { commands: [switchTo(LIVE, BRB)], budget_ms: 4_000 },
    results: [{ ok: false, error: "scene_guard", current_scene: { uuid: CHATTING.uuid, name: CHATTING.name } }],
    onAirAfter: CHATTING,
  },
  {
    name: "each switch looks at the scene on air at its turn",
    onAir: LIVE,
    body: { commands: [switchTo(BRB, LIVE), switchTo(CHATTING, LIVE)], budget_ms: 4_000 },
    results: [
      { ok: true, response: {} },
      { ok: false, error: "scene_guard", current_scene: { uuid: BRB.uuid, name: BRB.name } },
    ],
    onAirAfter: BRB,
  },
];

/** Batches a node answers with 400 and runs nothing of. */
export const REFUSED_BODIES: Record<string, unknown> = {
  "no commands": { commands: [] },
  "no commands field": {},
  "too many commands": { commands: Array.from({ length: 11 }, () => ({ request: "GetSceneList" })) },
  "a request that isn't on the list": { commands: [{ request: "SetProfileParameter" }] },
  "params that aren't an object": { commands: [{ request: "GetSceneList", params: [] }] },
  "a condition without scenes": { commands: [{ ...switchTo(LIVE), only_if_scene_in: [] }] },
  "a condition that isn't a scene id": { commands: [{ ...switchTo(LIVE), only_if_scene_in: ["Live"] }] },
  "a condition in upper case": { commands: [{ ...switchTo(LIVE), only_if_scene_in: ["ABCDEF01-2345-4789-8BCD-EF0123456789"] }] },
  "a budget that isn't a number": { commands: [switchTo(LIVE)], budget_ms: "soon" },
  "a budget of nothing": { commands: [switchTo(LIVE)], budget_ms: 0 },
};
