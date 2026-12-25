import { escapeMarkdown } from "discord.js";
import { breakMentions } from "@repo/discord-api/mentions";
import {
  elementTexts,
  findUnknownVariables,
  mapMessageTexts,
  placeholderFor,
  replaceVariables,
  type BuiltMessage,
  type MessageIssue,
  type VariableValues,
} from "@repo/discord-message";
import { BuiltMessageError } from "@/lib/built-message";

// Fills in a message a streamer made for their own server. Nothing in it pings:
// not what they typed, and not a name that looks like a mention.

export interface MessageFacts {
  serverName: string;
  memberCount: number;
  /** The Twitch channel of the account the server belongs to. Null when none is connected. */
  streamer: { name: string } | null;
}

/** Only what says something in any streamer's server. The dashboard offers the same ones. */
const VARIABLES = ["server.name", "server.member_count", "streamer.name", "streamer.url"] as const;
type VariableKey = (typeof VARIABLES)[number];

function readValues({ serverName, memberCount, streamer }: MessageFacts): Partial<Record<VariableKey, string>> {
  return {
    "server.name": serverName,
    "server.member_count": memberCount.toLocaleString("en-US"),
    ...(streamer && { "streamer.name": streamer.name }),
    // We keep the name Twitch shows. One in another script says nothing about the channel's address.
    ...(streamer && /^\w+$/.test(streamer.name) && { "streamer.url": `https://twitch.tv/${streamer.name.toLowerCase()}` }),
  };
}

const NO_VALUE: Partial<Record<VariableKey, string>> = {
  "streamer.name": "needs a Twitch channel, and your account has none connected. Type the name instead.",
  "streamer.url": "can't be filled in, because we don't know the address of your Twitch channel. Type it in the message instead.",
};

/** What stands in the way, apart from Discord's limits: those count once it is filled in. */
function findIssues(message: BuiltMessage, values: VariableValues): MessageIssue[] {
  const known = Object.keys(values);
  return message.elements.flatMap((element): MessageIssue[] => {
    const without = new Set(elementTexts(element).flatMap((text) => findUnknownVariables(text, known)));
    const unfilled = VARIABLES.filter((key) => without.has(key)).map((key) => `${placeholderFor(key)} ${NO_VALUE[key]}`);
    // The actions of the shared builder are about StreamWizard accounts and StreamWizard's own server.
    const buttons = element.type === "buttons" ? element.buttons.filter((button) => button.kind === "action") : [];
    return [
      ...unfilled.map((text) => ({ code: "unknown_variable" as const, elementId: element.id, message: text })),
      ...buttons.map(({ label }) => ({
        code: "button_incomplete" as const,
        elementId: element.id,
        message: `The button "${label.trim()}" doesn't work in your server. Take it out, or give it something else to do.`,
      })),
    ];
  });
}

/**
 * The message as it goes out, for publishBuiltMessage() without values. Throws
 * a BuiltMessageError when it can't be filled in. Placeholders we don't know
 * stay as typed.
 */
export function fillMessage(message: BuiltMessage, facts: MessageFacts): BuiltMessage {
  const values = readValues(facts);
  const issues = findIssues(message, values);
  if (issues.length > 0) throw new BuiltMessageError(issues);

  const escaped = Object.fromEntries(
    Object.entries(values).map(([key, value]) => [key, key === "streamer.url" ? value : escapeMarkdown(value)]),
  );
  // Plain text would show the backslashes.
  return mapMessageTexts(message, (text, spot) => breakMentions(replaceVariables(text, spot === "plain" ? values : escaped)));
}
