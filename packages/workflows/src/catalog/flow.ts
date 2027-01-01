import { z } from "zod";
import { ConditionSchema } from "../conditions/evaluate";
import { OTHERWISE_LABEL, PathsSchema, storedPaths } from "../conditions/paths";
import { pathShares, RandomPathsSchema, storedRandomPaths } from "../conditions/random-split";
import { pathEdgeKind } from "../definition/schema";
import { BUTTON_EVENT, LIVE_EVENT, WAITABLE_EVENTS, type WaitableEvent } from "../waits/waits";
import { BUTTON_NAME_MAX } from "./discord-fields";
import { defineAction, defineCondition, type StepDef } from "./types";

/** Longest single wait. Delays live in Redis only, so they stay short in v1. */
export const MAX_WAIT_SECONDS = 24 * 60 * 60;

/** Steps a run sits on for a while: shown as waiting, with a countdown when it is known how long. */
export function isWaitingStep(type: string): boolean {
  return type === "flow.wait" || type === "flow.wait_for" || type === "phone.snapshot";
}

/** "90 seconds", "5 minutes", "1 hour": a time in the largest whole unit. */
export function formatSeconds(seconds: number): string {
  if (seconds % 3600 === 0) return `${seconds / 3600} hour${seconds === 3600 ? "" : "s"}`;
  if (seconds % 60 === 0) return `${seconds / 60} minute${seconds === 60 ? "" : "s"}`;
  return `${seconds} second${seconds === 1 ? "" : "s"}`;
}

export const flowCondition = defineCondition({
  type: "flow.condition",
  kind: "condition",
  provider: "flow",
  category: "Checks and paths",
  label: "Only if",
  icon: "split",
  help: "Check something about the event. The flow continues down Yes or No.",
  config: z.object({ when: ConditionSchema }),
  fields: [{ key: "when", label: "Continue down Yes when", input: "condition" }],
  summary: () => "Check a condition",
});

export const flowChoosePath = defineCondition({
  type: "flow.choose_path",
  kind: "condition",
  provider: "flow",
  category: "Checks and paths",
  label: "Choose a path",
  icon: "git-branch",
  help: "Up to 5 paths, checked from the top: the first that matches is taken, Otherwise catches the rest.",
  config: z.object({ paths: PathsSchema }),
  fields: [{ key: "paths", label: "Paths", input: "paths" }],
  initialConfig: { paths: [{ id: "p1", name: "Path 1", when: { all: [] } }] },
  branches: (config) => [
    ...storedPaths(config).map((path) => ({ kind: pathEdgeKind(path.id), label: path.name || "Unnamed path" })),
    { kind: "otherwise" as const, label: OTHERWISE_LABEL },
  ],
  summary: (c) => `${c.paths.map((p) => p.name).join(", ")} or ${OTHERWISE_LABEL.toLowerCase()}`,
});

export const flowRandomSplit = defineCondition({
  type: "flow.random_split",
  kind: "condition",
  provider: "flow",
  category: "Checks and paths",
  label: "Random split",
  icon: "shuffle",
  help: "Take one of 2 to 5 paths at random. A bigger weight is taken more often.",
  config: z.object({ paths: RandomPathsSchema }),
  fields: [{ key: "paths", label: "Paths", input: "random_paths" }],
  initialConfig: {
    paths: [
      { id: "p1", name: "Path A", weight: 50 },
      { id: "p2", name: "Path B", weight: 50 },
    ],
  },
  branches: (config) => {
    const paths = storedRandomPaths(config);
    const shares = pathShares(paths);
    return paths.map((path, i) => ({ kind: pathEdgeKind(path.id), label: `${path.name || "Unnamed path"} · ${shares[i]}%` }));
  },
  summary: (c) => `Random: ${c.paths.map((p) => p.name).join(" or ")}`,
});

export const flowWait = defineAction({
  type: "flow.wait",
  kind: "action",
  provider: "flow",
  category: "Timing",
  label: "Wait",
  icon: "timer",
  help: "Pause before the next step.",
  config: z.object({ seconds: z.number().int().min(1).max(MAX_WAIT_SECONDS) }),
  fields: [{ key: "seconds", label: "How long", input: "duration_seconds", min: 1, max: MAX_WAIT_SECONDS }],
  summary: (c) => `Wait ${formatSeconds(c.seconds)}`,
});

/** A label inside a sentence. Names in it, like Discord, keep their capital. */
const midSentence = (label: string) => label.charAt(0).toLowerCase() + label.slice(1);

/** Something a viewer does on Twitch. */
const TWITCH_EVENTS = WAITABLE_EVENTS.map((e) => e.value).filter((event) => event !== BUTTON_EVENT && event !== LIVE_EVENT);

export const flowWaitFor = defineAction({
  type: "flow.wait_for",
  kind: "action",
  provider: "flow",
  category: "Timing",
  label: "Wait for something",
  icon: "hourglass",
  help: "Wait until something happens, like the raider following or someone typing !yes. If it doesn't happen in time, the run goes the other way.",
  config: z.object({
    event: z.enum(WAITABLE_EVENTS.map((e) => e.value) as [WaitableEvent, ...WaitableEvent[]]),
    /** "same": only the person from the trigger (the raider, the chatter); anyone when the trigger has no person. */
    who: z.enum(["anyone", "same"]).default("anyone"),
    /** Chat only: the message must start with this command. */
    command: z
      .string()
      .regex(/^(![A-Za-z0-9_]{1,30})?$/, "A command is ! and a word, like !yes.")
      .default(""),
    /** Discord only: the name of a button this workflow put under a message. "" is any of them. */
    button: z.string().trim().max(BUTTON_NAME_MAX).default(""),
    seconds: z.number().int().min(5).max(MAX_WAIT_SECONDS).default(60),
  }),
  fields: [
    { key: "event", label: "Wait for", input: "select", options: WAITABLE_EVENTS },
    {
      key: "who",
      label: "From",
      input: "select",
      options: [
        { value: "anyone", label: "Anyone" },
        { value: "same", label: "The same person as the trigger" },
      ],
      showWhen: { key: "event", in: [...TWITCH_EVENTS, BUTTON_EVENT] },
    },
    { key: "command", label: "Command", input: "text", placeholder: "!yes", help: "Only a message starting with this. Leave empty for any message.", showWhen: { key: "event", in: ["stream.chat_message"] } },
    {
      key: "button",
      label: "Button name",
      input: "text",
      placeholder: "join",
      help: "Only counts under a message this workflow sent in this run. Leave empty for any of its buttons.",
      showWhen: { key: "event", in: [BUTTON_EVENT] },
    },
    { key: "seconds", label: "Give up after", input: "duration_seconds", min: 5, max: MAX_WAIT_SECONDS },
  ],
  initialConfig: { event: "stream.follow", who: "same", command: "", seconds: 300 },
  branches: () => [
    { kind: "yes" as const, label: "It happened" },
    { kind: "no" as const, label: "Time ran out" },
  ],
  outputs: [
    { key: "name", label: "Their name", type: "string", showWhen: { key: "event", in: [...TWITCH_EVENTS, BUTTON_EVENT] } },
    { key: "id", label: "Their Twitch id", type: "string", person: "Person who did it", hidden: true, showWhen: { key: "event", in: TWITCH_EVENTS } },
    { key: "id", label: "Their Discord id", type: "string", discordPerson: "Person who pressed it", hidden: true, showWhen: { key: "event", in: [BUTTON_EVENT] } },
    { key: "text", label: "What they wrote", type: "string", typed: true, showWhen: { key: "event", in: TWITCH_EVENTS } },
    { key: "button", label: "Button they pressed", type: "string", showWhen: { key: "event", in: [BUTTON_EVENT] } },
  ],
  summary: (c) => `Wait up to ${formatSeconds(c.seconds)} for ${midSentence(WAITABLE_EVENTS.find((e) => e.value === c.event)?.label ?? "it")}`,
});

export const flowEnd = defineAction({
  type: "flow.end",
  kind: "action",
  provider: "flow",
  category: "Checks and paths",
  label: "End",
  icon: "circle-stop",
  help: "Stop here.",
  config: z.object({}),
  fields: [],
  summary: () => "End",
});

/** Does nothing. Used to test the pipeline end to end (a hand-inserted event). */
export const flowNoop = defineAction({
  type: "flow.noop",
  kind: "action",
  provider: "flow",
  label: "Do nothing",
  icon: "circle-dashed",
  help: "A step that does nothing, for testing.",
  config: z.object({}),
  fields: [],
  summary: () => "Do nothing",
  hidden: true,
});

export const FLOW_STEPS: readonly StepDef[] = [flowCondition, flowChoosePath, flowRandomSplit, flowWait, flowWaitFor, flowEnd, flowNoop];
