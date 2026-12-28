import type { CommandValue } from "./values";
import { EXTRA_VALUES } from "./values";

/**
 * The commands every streamer can switch on. An entry here is all a default
 * command needs, but for one that does something: that is in actions.ts, under
 * the same id. The id is also in the database, so it never changes.
 */

export const ACTIONS = ["shoutout", "set_title", "set_game", "clip", "edit_commands"] as const;
export type CommandAction = (typeof ACTIONS)[number];

type Builtin = {
  /** Its name until the streamer picks another. */
  name: string;
  /** One line, also what Discord shows with the slash command. */
  description: string;
  /** What it says. "" when only the streamer can know that: it can't be on without a text then. */
  answer: string;
  /** What it says instead when this value is empty: nobody follows the channel "for ". */
  whenEmpty?: { path: string; answer: string };
  /** Who can use it until the streamer changes that. */
  who: "everyone" | "moderators";
  /**
   * Where it is on until the streamer changes that. Left out: on both. Not where
   * people see it already (the title is next to the chat) or have a button for it.
   */
  startsOn?: "twitch" | "discord";
  /** It can't work in Discord at all. */
  twitchOnly?: true;
  action?: CommandAction;
  /** The bot picks the words itself, because they depend on what somebody typed. */
  fixedAnswer?: true;
  /** Somebody types something after it. */
  takesText?: "optional" | "required";
  textHint?: string;
  values?: readonly CommandValue[];
};

export const BUILTINS = {
  commands: {
    name: "commands",
    description: "Shows which commands there are",
    answer: "You can use: {{ event.commands }}",
    who: "everyone",
    values: [EXTRA_VALUES.commands],
  },
  socials: { name: "socials", description: "Shows where else to follow the channel", answer: "", who: "everyone" },
  settitle: {
    name: "settitle",
    description: "Changes the stream title",
    answer: "The title is now: {{ event.title }}",
    startsOn: "twitch",
    who: "moderators",
    action: "set_title",
    takesText: "required",
    textHint: "The new title",
  },
  setgame: {
    name: "setgame",
    description: "Changes the game",
    answer: "The game is now {{ event.game }}.",
    startsOn: "twitch",
    who: "moderators",
    action: "set_game",
    takesText: "required",
    textHint: "The game",
  },
  cmd: {
    name: "cmd",
    description: "Adds, changes or removes a command",
    answer: "",
    fixedAnswer: true,
    startsOn: "twitch",
    who: "moderators",
    action: "edit_commands",
    takesText: "required",
    textHint: "add !name what it says",
  },
  followage: {
    name: "followage",
    description: "Shows how long you follow the channel",
    answer: "{{ event.name }} has followed {{ event.channel }} for {{ event.follow_time }}.",
    whenEmpty: { path: "event.follow_time", answer: "{{ event.name }} doesn't follow {{ event.channel }} yet." },
    startsOn: "twitch",
    who: "everyone",
  },
  accountage: {
    name: "accountage",
    description: "Shows how old your Twitch account is",
    answer: "{{ event.name }} joined Twitch {{ event.account_age }} ago.",
    startsOn: "twitch",
    who: "everyone",
  },
  discord: { name: "discord", description: "Shows the link to the Discord server", answer: "", startsOn: "twitch", who: "everyone" },
  lurk: {
    name: "lurk",
    description: "Tells chat you're watching quietly",
    answer: "{{ event.name }} is lurking. Enjoy the stream!",
    who: "everyone",
    twitchOnly: true,
  },
  so: {
    name: "so",
    description: "Sends people to another streamer",
    answer: 'Go check out {{ event.target }} at {{ event.target_link }}! They last played {{ event.target_game | "something fun" }}.',
    who: "moderators",
    twitchOnly: true,
    action: "shoutout",
    takesText: "required",
    values: [EXTRA_VALUES.target, EXTRA_VALUES.target_link, EXTRA_VALUES.target_game],
  },
  uptime: {
    name: "uptime",
    description: "Shows how long the stream is live",
    answer: "{{ event.channel }} has been live for {{ event.uptime }}.",
    whenEmpty: { path: "event.uptime", answer: "{{ event.channel }} isn't live right now." },
    startsOn: "discord",
    who: "everyone",
  },
  title: {
    name: "title",
    description: "Shows the stream title",
    answer: "{{ event.title }}",
    whenEmpty: { path: "event.title", answer: "There's no title right now." },
    startsOn: "discord",
    who: "everyone",
  },
  game: {
    name: "game",
    description: "Shows the game",
    answer: "{{ event.channel }} is playing {{ event.game }}.",
    whenEmpty: { path: "event.game", answer: "There's no game set right now." },
    startsOn: "discord",
    who: "everyone",
  },
  clip: {
    name: "clip",
    description: "Makes a clip of the stream",
    answer: "Clip made: {{ event.clip }}",
    startsOn: "discord",
    who: "moderators",
    action: "clip",
    values: [EXTRA_VALUES.clip],
  },
} as const satisfies Record<string, Builtin>;

export type BuiltinId = keyof typeof BUILTINS;
export const BUILTIN_IDS = Object.keys(BUILTINS) as [BuiltinId, ...BuiltinId[]];

export const builtinOf = (id: BuiltinId | null): Builtin | null => (id === null ? null : BUILTINS[id]);
