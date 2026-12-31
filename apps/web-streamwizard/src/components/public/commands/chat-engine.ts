import { BOT, type DemoChatLine, YOU } from "@/components/public/common/demo-chat";

/**
 * The bot behind the chat a visitor can type in. The answers are the ones of
 * our ready-made commands (`@repo/workflows/templates/ready-made` and
 * `@repo/commands/builtins`), about a made-up stream. Nothing leaves the page.
 */

export type Answers = Readonly<Record<string, string>>;

export const START_ANSWERS: Answers = {
  uptime: "The stream has been live for 2 hours, 14 minutes.",
  followage: "@you has been following for 1 year, 3 months.",
  quote: '#12: "I\'m not lost, I\'m exploring" | Minecraft | 14 Nov 2026',
  lurk: "@you is lurking. Enjoy the stream!",
  game: "Game: Minecraft",
};

/** One the visitor made can't push these out, like in the real thing. */
const isReadyMade = (name: string) => name in START_ANSWERS || name === "cmd" || name === "commands";

const NAME = /^!?([a-z0-9_]{1,30})$/i;

const list = (answers: Answers) => ["commands", ...Object.keys(answers)].map((name) => `!${name}`).join(", ");

function changeCommands(rest: string, answers: Answers): { says: string; answers: Answers } {
  const [, word, typed, text] = /^(\S+)\s+(\S+)\s*([\s\S]*)$/.exec(rest) ?? [];
  const name = typed && NAME.exec(typed)?.[1]?.toLowerCase();
  const answer = text?.trim() ?? "";
  if (word === "add" && typed && answer) {
    if (!name || /^[/.]/.test(answer)) return { says: "That can't be a command | Command: one word with letters and numbers | Text: can't start with /", answers };
    if (isReadyMade(name) || Object.hasOwn(answers, name)) return { says: `!${name} is already there | Change it: !cmd edit !${name} <new text>`, answers };
    return { says: `Added !${name} | You can use it now`, answers: { ...answers, [name]: answer } };
  }
  if (name && (word === "edit" || word === "remove") && (word === "remove" || answer)) {
    if (isReadyMade(name)) return { says: `!${name} can't be ${word === "edit" ? "changed" : "removed"} from chat | Do it on the StreamWizard dashboard`, answers };
    if (!Object.hasOwn(answers, name)) return { says: word === "edit" ? `There's no !${name} | Add it: !cmd add !${name} <text>` : `There's no !${name}`, answers };
    if (word === "edit") return { says: `Changed !${name}`, answers: { ...answers, [name]: answer } };
    const { [name]: _gone, ...left } = answers;
    return { says: `Removed !${name}`, answers: left };
  }
  return { says: "How to use: !cmd add !<command> <text> | !cmd edit !<command> <new text> | !cmd remove !<command>", answers };
}

/** What the bot says to a message, or null when it stays quiet. */
export function reply(message: string, answers: Answers): { says: string | null; answers: Answers } {
  const [, typed, rest = ""] = /^!(\S+)\s*([\s\S]*)$/.exec(message.trim()) ?? [];
  if (!typed) return { says: null, answers };
  const name = typed.toLowerCase();
  if (name === "cmd") return changeCommands(rest, answers);
  if (name === "commands") return { says: `You can use: ${list(answers)}`, answers };
  return { says: Object.hasOwn(answers, name) ? answers[name]! : null, answers };
}

const line = (id: number, who: typeof BOT | typeof YOU, text: string): DemoChatLine => ({ id, ...who, text });

/** The chat after the visitor said something. */
export function say(lines: readonly DemoChatLine[], message: string, says: string | null): DemoChatLine[] {
  const next = lines.length;
  return [...lines, line(next, YOU, message), ...(says === null ? [] : [line(next + 1, BOT, says)])];
}
