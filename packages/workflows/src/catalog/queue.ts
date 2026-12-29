import { QUEUE_LIMITS } from "@repo/schemas/viewer-queue";
import { z } from "zod";
import { isOneVariable } from "../variables/resolve";
import { filter, SAMPLE_HEAD } from "./twitch";
import { defineAction, defineTrigger, type OutputDef, type StepDef } from "./types";
import { ways } from "./ways";

/**
 * The viewer queue: people type !join in chat to play along, and the streamer
 * sees them on the Queue tab of the Commands page. The bot itself does !join,
 * !leave and !queue; these steps are what the streamer and their mods do.
 */

const WAITING: OutputDef = { key: "waiting", label: "How many wait", type: "number" };
const PLAYERS: readonly OutputDef[] = [
  { key: "names", label: "Who is up", type: "string", namesPerson: true },
  { key: "mentions", label: "Who is up, with an @", type: "string", namesPerson: true },
  { key: "gameNames", label: "Their names in the game", type: "string", namesPerson: true },
  { key: "count", label: "How many are up", type: "number" },
  { ...WAITING, label: "How many still wait" },
];

export const queueTurn = defineTrigger({
  type: "queue.turn",
  kind: "trigger",
  provider: "queue",
  event: "queue.turn",
  label: "It's somebody's turn",
  icon: "users",
  help: "Runs when the next ones are taken from your queue, on the Queue tab or in chat. The bot already tells them in chat, with the text on the Queue tab.",
  config: z.object({ filter }),
  fields: [],
  outputs: PLAYERS,
  sample: {
    ...SAMPLE_HEAD,
    provider: "streamwizard",
    type: "queue.turn",
    data: { names: "Anna and Ben", mentions: "@Anna and @Ben", gameNames: "AnnaPlays and Ben", count: 2, waiting: 10 },
  },
  summary: () => "When it's somebody's turn in the queue",
});

const action = { kind: "action", provider: "queue", skippedInTest: "Your queue doesn't change in a test run." } as const;

export const queueOpen = defineAction({
  ...action,
  type: "queue.open",
  label: "Open or close the queue",
  icon: "users",
  help: "Open, people can join with !join. Closed, nobody new comes in, and who waits keeps their place.",
  config: z.object({ to: z.enum(["open", "close"]).default("open") }),
  fields: [
    {
      key: "to",
      label: "What to do",
      input: "select",
      options: [
        { value: "open", label: "Open it" },
        { value: "close", label: "Close it" },
      ],
    },
  ],
  outputs: [WAITING],
  branches: ways({ done: "Done", already: "It already was" }),
  summary: (c) => (c.to === "open" ? "Open the queue" : "Close the queue"),
});

const { playersPerGame } = QUEUE_LIMITS;
const HOW_MANY = `Pick a number from 1 to ${playersPerGame}, or leave it empty.`;
const isCount = (value: string) => value === "" || isOneVariable(value) || (/^\d{1,2}$/.test(value) && Number(value) >= 1 && Number(value) <= playersPerGame);

export const queueNext = defineAction({
  ...action,
  type: "queue.next",
  label: "Take the next ones",
  icon: "circle-play",
  help: "Takes the next people from your queue to play. The bot tells them in chat, with the text on the Queue tab.",
  config: z.object({ count: z.string().trim().max(200).refine(isCount, HOW_MANY).default("") }),
  fields: [{ key: "count", label: "How many", input: "template", oneNumber: true, min: 1, placeholder: "As you set it", help: "Empty: as many as you set on the Queue tab." }],
  outputs: PLAYERS,
  branches: ways({ done: "Taken", nobody: "Nobody waits" }),
  summary: (c) => (/^\d+$/.test(c.count) ? `Take the next ${c.count} from the queue` : "Take the next ones from the queue"),
});

export const queueEmpty = defineAction({
  ...action,
  type: "queue.empty",
  label: "Empty the queue",
  icon: "circle-minus",
  help: "Takes everybody out, and forgets who played. It stays open or closed, as it was.",
  config: z.object({}),
  fields: [],
  outputs: [{ key: "count", label: "How many were in it", type: "number" }],
  branches: ways({ done: "Emptied", nobody: "Nobody was in it" }),
  summary: () => "Empty the queue",
});

export const QUEUE_STEPS: readonly StepDef[] = [queueTurn, queueOpen, queueNext, queueEmpty];
