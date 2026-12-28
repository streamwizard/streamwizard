import type { Condition } from "../conditions/evaluate";
import { DEFINITION_SCHEMA_VERSION, type WorkflowDefinition, type WorkflowNode } from "../definition/schema";
import type { TemplateCommand, WorkflowTemplate } from "./templates";

/**
 * The commands on the Commands page that do or look up something. Switching
 * one on makes its workflow, which the streamer can change like any other. An
 * account has each of them once, and they don't count towards the plan's
 * number of workflows. That is why the database knows these ids too
 * (workflows.ready_made): a new one here needs a migration.
 */
export const READY_MADE_IDS = ["settitle", "setgame", "cmd", "uptime", "title", "game", "followage", "accountage"] as const;
export type ReadyMadeId = (typeof READY_MADE_IDS)[number];

/** `slug`: its id, and what people type. `description` is the line on the Commands page. */
export type ReadyMade = WorkflowTemplate & { slug: ReadyMadeId; command: TemplateCommand };

/** Long enough that a chat repeating it gets one answer. */
const FOR_CHAT = { who: "everyone", cooldown: { globalSeconds: 5, userSeconds: 0 } } as const;
const FOR_MODS = { who: "moderator", cooldown: { globalSeconds: 0, userSeconds: 0 } } as const;

type Step = Omit<WorkflowNode, "id">;

const trigger: WorkflowNode = { id: "trigger", type: "command.used", config: {} };
const say = (id: string, message: string): WorkflowNode => ({ id, type: "twitch.send_chat", config: { message, sendAs: "bot" } });

/** Does one step, then says something. Its values are `steps.first.…`. */
function thenSay(first: Step, message: string): WorkflowDefinition {
  return {
    schemaVersion: DEFINITION_SCHEMA_VERSION,
    nodes: [trigger, { id: "first", ...first }, say("tell", message)],
    edges: [
      { from: "trigger", to: "first", kind: "next" },
      { from: "first", to: "tell", kind: "next" },
    ],
  };
}

/** Does one step, and says something else when `when` isn't so. */
function thenSayEither(first: Step, when: Condition, yes: string, no: string): WorkflowDefinition {
  return {
    schemaVersion: DEFINITION_SCHEMA_VERSION,
    nodes: [trigger, { id: "first", ...first }, { id: "check", type: "flow.condition", config: { when } }, say("yes", yes), say("no", no)],
    edges: [
      { from: "trigger", to: "first", kind: "next" },
      { from: "first", to: "check", kind: "next" },
      { from: "check", to: "yes", kind: "yes" },
      { from: "check", to: "no", kind: "no" },
    ],
  };
}

const hasValue = (field: string): Condition => ({ all: [{ field, op: "exists" }] });
const isYes = (field: string): Condition => ({ all: [{ field, op: "eq", value: true }] });

const LOOK_AT_STREAM: Step = { type: "twitch.stream_now", config: {} };
const LOOK_AT_VIEWER: Step = { type: "twitch.lookup_viewer", config: { userId: "{{ event.user.id }}" } };

/** `!cmd add !rules Be nice`: a path for each first word, which does it and says what happened. */
function changeCommands(): WorkflowDefinition {
  const name = "{{ event.secondWord }}";
  const answer = "{{ event.afterSecondWord }}";
  const ways = [
    { word: "add", label: "Add", config: { name, answer } },
    { word: "edit", label: "Edit", config: { name, answer } },
    { word: "remove", label: "Remove", config: { name } },
  ];
  const typed = "!{{ event.command }}";
  return {
    schemaVersion: DEFINITION_SCHEMA_VERSION,
    nodes: [
      trigger,
      {
        id: "choose",
        type: "flow.choose_path",
        config: { paths: ways.map(({ word, label }, i) => ({ id: `p${i + 1}`, name: label, when: { all: [{ field: "event.firstWord", op: "eq", value: word }] } })) },
      },
      ...ways.flatMap(({ word, config }) => [{ id: word, type: `command.${word}`, config }, say(`${word}_tell`, `{{ steps.${word}.result }}`)]),
      say("help", `Type ${typed} add !name what it says, ${typed} edit !name what it says, or ${typed} remove !name`),
    ],
    edges: [
      { from: "trigger", to: "choose", kind: "next" },
      ...ways.flatMap(({ word }, i): WorkflowDefinition["edges"] => [
        { from: "choose", to: word, kind: `path:p${i + 1}` },
        { from: word, to: `${word}_tell`, kind: "next" },
      ]),
      { from: "choose", to: "help", kind: "otherwise" },
    ],
  };
}

export const READY_MADE: Record<ReadyMadeId, ReadyMade> = {
  settitle: {
    slug: "settitle",
    name: "Change the title",
    description: "Changes your stream title",
    icon: "pencil",
    needsOverlayPlayer: false,
    command: { name: "settitle", ...FOR_MODS },
    build: () =>
      thenSayEither(
        { type: "twitch.channel_info", config: { title: "{{ event.text }}" } },
        hasValue("steps.first.title"),
        "The title is now: {{ steps.first.title }}",
        "The title didn't change. Type it like this: !settitle My new title",
      ),
  },
  setgame: {
    slug: "setgame",
    name: "Change the game",
    description: "Changes your game",
    icon: "pencil",
    needsOverlayPlayer: false,
    command: { name: "setgame", ...FOR_MODS },
    build: () =>
      thenSayEither(
        { type: "twitch.channel_info", config: { category: "{{ event.text }}" } },
        hasValue("steps.first.category"),
        "The game is now {{ steps.first.category }}.",
        "The game didn't change. Type a game Twitch knows, like this: !setgame Minecraft",
      ),
  },
  cmd: {
    slug: "cmd",
    name: "Change commands from chat",
    description: "Lets your mods add, change and remove commands in chat",
    icon: "pencil",
    needsOverlayPlayer: false,
    command: { name: "cmd", ...FOR_MODS },
    build: changeCommands,
  },
  uptime: {
    slug: "uptime",
    name: "How long you're live",
    description: "Shows how long you're live",
    icon: "activity",
    needsOverlayPlayer: false,
    command: { name: "uptime", ...FOR_CHAT },
    build: () =>
      thenSayEither(LOOK_AT_STREAM, isYes("steps.first.live"), "The stream has been live for {{ steps.first.uptime }}.", "The stream isn't live right now."),
  },
  title: {
    slug: "title",
    name: "Show the title",
    description: "Shows your stream title",
    icon: "activity",
    needsOverlayPlayer: false,
    command: { name: "title", ...FOR_CHAT },
    build: () => thenSay(LOOK_AT_STREAM, 'Title: {{ steps.first.title | "none right now" }}'),
  },
  game: {
    slug: "game",
    name: "Show the game",
    description: "Shows your game",
    icon: "activity",
    needsOverlayPlayer: false,
    command: { name: "game", ...FOR_CHAT },
    build: () => thenSay(LOOK_AT_STREAM, 'Game: {{ steps.first.category | "none right now" }}'),
  },
  followage: {
    slug: "followage",
    name: "How long they follow",
    description: "Shows how long somebody follows you",
    icon: "user-search",
    needsOverlayPlayer: false,
    command: { name: "followage", ...FOR_CHAT },
    build: () =>
      thenSayEither(
        LOOK_AT_VIEWER,
        isYes("steps.first.follows"),
        "{{ event.name }} has been following for {{ steps.first.followTime }}.",
        "{{ event.name }} doesn't follow yet.",
      ),
  },
  accountage: {
    slug: "accountage",
    name: "How old their account is",
    description: "Shows how old somebody's Twitch account is",
    icon: "user-search",
    needsOverlayPlayer: false,
    command: { name: "accountage", ...FOR_CHAT },
    build: () => thenSay(LOOK_AT_VIEWER, "{{ event.name }} joined Twitch {{ steps.first.accountAge }} ago."),
  },
};
