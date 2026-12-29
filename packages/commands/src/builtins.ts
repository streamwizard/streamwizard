import type { CommandValue } from "./values";
import { EXTRA_VALUES } from "./values";

/**
 * The ready-made commands that say a text, and those of the viewer queue. Any
 * other one that does or looks up something is a workflow (@repo/workflows,
 * templates/ready-made.ts). The id is also in the database, so it never changes.
 */
export type BuiltinAction = "queue.join" | "queue.leave" | "queue.show";

type Builtin = {
  /** Its name until the streamer picks another. */
  name: string;
  /** One line, also what Discord shows with the slash command. */
  description: string;
  /** What it says. "" when only the streamer can know that: it can't be on without a text then. */
  answer: string;
  /** The bot does this by itself, and says how it went: there is no text to change. It isn't a workflow because a whole chat can use it at once. */
  does?: BuiltinAction;
  /** For one that everybody has to be able to use right after somebody else. */
  noCooldown?: true;
  /** Also on in Discord until the streamer changes that. The other ones start in Twitch chat only. */
  startsInDiscord?: true;
  /** It can't work in Discord at all. */
  twitchOnly?: true;
  values?: readonly CommandValue[];
};

export const BUILTINS = {
  commands: {
    name: "commands",
    description: "Shows which commands there are",
    answer: "You can use: {{ event.commands }}",
    startsInDiscord: true,
    values: [EXTRA_VALUES.commands],
  },
  socials: { name: "socials", description: "Shows where else to follow the channel", answer: "", startsInDiscord: true },
  discord: { name: "discord", description: "Shows the link to the Discord server", answer: "" },
  lurk: { name: "lurk", description: "Tells chat you're watching quietly", answer: "{{ event.name }} is lurking. Enjoy the stream!", twitchOnly: true },
  join: { name: "join", description: "Get in the queue to play along", answer: "", does: "queue.join", noCooldown: true, startsInDiscord: true },
  leave: { name: "leave", description: "Get out of the queue", answer: "", does: "queue.leave", noCooldown: true, startsInDiscord: true },
  // In Discord the message with the Join button shows it.
  queue: { name: "queue", description: "Shows who is next, and how many wait", answer: "", does: "queue.show", twitchOnly: true },
} as const satisfies Record<string, Builtin>;

export type BuiltinId = keyof typeof BUILTINS;
export const BUILTIN_IDS = Object.keys(BUILTINS) as [BuiltinId, ...BuiltinId[]];

export const builtinOf = (id: BuiltinId | null): Builtin | null => (id === null ? null : BUILTINS[id]);
