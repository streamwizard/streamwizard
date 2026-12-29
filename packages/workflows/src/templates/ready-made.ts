import { QUOTE_LIMITS } from "@repo/schemas/quotes";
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
export const READY_MADE_IDS = ["settitle", "setgame", "cmd", "uptime", "title", "game", "followage", "accountage", "quote", "addquote", "removequote", "timer", "next", "setqueue"] as const;
export type ReadyMadeId = (typeof READY_MADE_IDS)[number];

/** `slug`: its id, and what people type. `description` is the line on the Commands page. */
export type ReadyMade = WorkflowTemplate & { slug: ReadyMadeId; command: TemplateCommand };

/** Long enough that a chat repeating it gets one answer. */
const FOR_CHAT = { who: "everyone", cooldown: { globalSeconds: 5, userSeconds: 0 } } as const;
const FOR_MODS = { who: "moderator", cooldown: { globalSeconds: 0, userSeconds: 0 } } as const;

type Step = Omit<WorkflowNode, "id">;

const trigger: WorkflowNode = { id: "trigger", type: "command.used", config: {} };
const say = (id: string, message: string): WorkflowNode => ({ id, type: "command.answer", config: { message } });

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

/** Does one step that has a way out for each outcome, and says the text of the one it takes. Null: that one says nothing. */
function thenSayOutcome(first: Step, says: Record<string, string | null>): WorkflowDefinition {
  const outcomes = Object.keys(says);
  return {
    schemaVersion: DEFINITION_SCHEMA_VERSION,
    nodes: [trigger, { id: "first", ...first }, ...Object.entries(says).map(([outcome, text]) => (text === null ? { id: outcome, type: "flow.end", config: {} } : say(outcome, text)))],
    edges: [
      { from: "trigger", to: "first", kind: "next" },
      ...outcomes.map((outcome): WorkflowDefinition["edges"][number] => ({ from: "first", to: outcome, kind: `path:${outcome}` })),
    ],
  };
}

const hasValue = (field: string): Condition => ({ all: [{ field, op: "exists" }] });
const isYes = (field: string): Condition => ({ all: [{ field, op: "eq", value: true }] });

const LOOK_AT_STREAM: Step = { type: "twitch.stream_now", config: {} };
const LOOK_AT_VIEWER: Step = { type: "twitch.lookup_viewer", config: { userId: "{{ event.user.id }}" } };

const typed = (field: string): Condition => ({ field: `event.${field}`, op: "exists" });

/** One thing a command can do: `word` is what they type first, `needs` what has to come after it. */
type WordPath = { word: string; label: string; step: Step; needs: Condition[]; says: Record<string, string> };

/** Does what the first word says. Every way it can go has its own text, so all the bot can say is there to read; `help` is for anything else they type. */
function doByFirstWord(paths: WordPath[], help: string): WorkflowDefinition {
  return {
    schemaVersion: DEFINITION_SCHEMA_VERSION,
    nodes: [
      trigger,
      {
        id: "choose",
        type: "flow.choose_path",
        config: { paths: paths.map(({ word, label, needs }) => ({ id: word, name: label, when: { all: [{ field: "event.firstWord", op: "eq", value: word }, ...needs] } })) },
      },
      ...paths.flatMap(({ word, step, says }) => [{ id: word, ...step }, ...Object.entries(says).map(([outcome, message]) => say(`${word}_${outcome}`, message))]),
      say("help", help),
    ],
    edges: [
      { from: "trigger", to: "choose", kind: "next" },
      ...paths.flatMap(({ word, says }): WorkflowDefinition["edges"] => [
        { from: "choose", to: word, kind: `path:${word}` },
        ...Object.keys(says).map((outcome): WorkflowDefinition["edges"][number] => ({ from: word, to: `${word}_${outcome}`, kind: `path:${outcome}` })),
      ]),
      { from: "choose", to: "help", kind: "otherwise" },
    ],
  };
}

const TYPED_COMMAND = "!{{ event.command }}";

/** `!cmd add !rules Be nice`. */
function changeCommands(): WorkflowDefinition {
  const cmd = TYPED_COMMAND;
  const name = "{{ event.secondWord }}";
  const answer = "{{ event.afterSecondWord }}";
  return doByFirstWord(
    [
      {
        word: "add",
        label: "Add",
        step: { type: "command.add", config: { name, answer } },
        needs: [typed("secondWord"), typed("afterSecondWord")],
        says: {
          done: "Added {{ steps.add.name }} | You can use it now",
          taken: `{{ steps.add.name }} is already there | Change it: ${cmd} edit {{ steps.add.name }} <new text>`,
          refused: "That can't be a command | Command: one word with letters and numbers | Text: can't start with /",
        },
      },
      {
        word: "edit",
        label: "Edit",
        step: { type: "command.edit", config: { name, answer } },
        needs: [typed("secondWord"), typed("afterSecondWord")],
        says: {
          done: "Changed {{ steps.edit.name }}",
          missing: `There's no {{ steps.edit.name }} | Add it: ${cmd} add {{ steps.edit.name }} <text>`,
          refused: "{{ steps.edit.name }} can't be changed from chat | Do it on the StreamWizard dashboard",
        },
      },
      {
        word: "remove",
        label: "Remove",
        step: { type: "command.remove", config: { name } },
        needs: [typed("secondWord")],
        says: {
          done: "Removed {{ steps.remove.name }}",
          missing: "There's no {{ steps.remove.name }}",
          refused: "{{ steps.remove.name }} can't be removed from chat | Do it on the StreamWizard dashboard",
        },
      },
    ],
    `How to use: ${cmd} add !<command> <text> | ${cmd} edit !<command> <new text> | ${cmd} remove !<command>`,
  );
}

/** `!timer off Discord link`: the name is everything after the first word. */
function switchTimers(): WorkflowDefinition {
  const path = (to: "on" | "off", label: string): WordPath => ({
    word: to,
    label,
    step: { type: "timer.switch", config: { name: "{{ event.secondWord }} {{ event.afterSecondWord }}", to } },
    needs: [typed("secondWord")],
    says: {
      done: `Timer {{ steps.${to}.name }} is ${to}`,
      missing: `There's no timer {{ steps.${to}.name }}`,
    },
  });
  return doByFirstWord([path("on", "On"), path("off", "Off")], `How to use: ${TYPED_COMMAND} on <name> | ${TYPED_COMMAND} off <name>`);
}

/** `!setqueue open`. */
function setQueue(): WorkflowDefinition {
  const cmd = TYPED_COMMAND;
  return doByFirstWord(
    [
      {
        word: "open",
        label: "Open",
        step: { type: "queue.open", config: { to: "open" } },
        needs: [],
        says: { done: "The queue is open | Type !join to play along", already: "The queue is already open" },
      },
      {
        word: "close",
        label: "Close",
        step: { type: "queue.open", config: { to: "close" } },
        needs: [],
        says: { done: "The queue is closed | Who waits keeps their place", already: "The queue is already closed" },
      },
      {
        word: "empty",
        label: "Empty",
        step: { type: "queue.empty", config: {} },
        needs: [],
        says: { done: "The queue is empty now", nobody: "Nobody was in the queue" },
      },
    ],
    `How to use: ${cmd} open | ${cmd} close | ${cmd} empty`,
  );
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
        "The title didn't change | How to use: !settitle <new title>",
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
        "The game didn't change | How to use: !setgame <game on Twitch> | Example: !setgame Minecraft",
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
  quote: {
    slug: "quote",
    name: "Show a quote",
    description: "Shows a random quote, or the one they ask for",
    icon: "quote",
    needsOverlayPlayer: false,
    command: { name: "quote", ...FOR_CHAT, onDiscord: true },
    build: () =>
      thenSayOutcome(
        { type: "quote.get", config: { find: "{{ event.text }}" } },
        {
          done: '#{{ steps.first.number }}: "{{ steps.first.text }}" | {{ steps.first.gameAndDate }}',
          missing: "No quote found",
        },
      ),
  },
  addquote: {
    slug: "addquote",
    name: "Save a quote",
    description: "Lets your mods save a quote",
    icon: "quote",
    needsOverlayPlayer: false,
    command: { name: "addquote", ...FOR_MODS },
    build: () =>
      thenSayOutcome(
        { type: "quote.save", config: { text: "{{ event.text }}" } },
        {
          done: "Saved as quote #{{ steps.first.number }}",
          refused: `The quote isn't saved | How to use: !addquote <text> | At most ${QUOTE_LIMITS.text} characters`,
          full: "There's no room for more quotes | Remove one first: !removequote <number>",
        },
      ),
  },
  removequote: {
    slug: "removequote",
    name: "Remove a quote",
    description: "Lets your mods remove a quote",
    icon: "quote",
    needsOverlayPlayer: false,
    command: { name: "removequote", ...FOR_MODS },
    build: () =>
      thenSayOutcome(
        { type: "quote.remove", config: { number: "{{ event.firstWord }}" } },
        {
          done: "Removed quote #{{ steps.first.number }}",
          missing: "There's no quote with that number | How to use: !removequote <number>",
        },
      ),
  },
  timer: {
    slug: "timer",
    name: "Switch a timer on or off",
    description: "Lets your mods switch your timers on and off",
    icon: "timer",
    needsOverlayPlayer: false,
    command: { name: "timer", ...FOR_MODS },
    build: switchTimers,
  },
  next: {
    slug: "next",
    name: "Take the next ones",
    description: "Lets your mods take the next ones from the queue",
    icon: "users",
    needsOverlayPlayer: false,
    command: { name: "next", ...FOR_MODS },
    // Whose turn it is, the bot says after every "next", also after the button on the Queue tab.
    build: () => thenSayOutcome({ type: "queue.next", config: { count: "{{ event.firstWord }}" } }, { done: null, nobody: "Nobody is waiting" }),
  },
  setqueue: {
    slug: "setqueue",
    name: "Open or close the queue",
    description: "Lets your mods open, close and empty the queue",
    icon: "users",
    needsOverlayPlayer: false,
    command: { name: "setqueue", ...FOR_MODS },
    build: setQueue,
  },
};
