import type { BuiltMessage, MessageElement } from "./schema";

// Placeholders look like [server.name]. The dot is required and a "(" may not
// follow, so ordinary bracketed text and markdown links, [twitch.tv](https://…)
// included, stay text.
//
// Texts a streamer writes use a shorter form, {title}. That is ordinary text
// too, so it only counts where the feature has a variable with a short name.

export interface VariableDefinition {
  /** Without brackets: "server.name", or a short name like "title". */
  key: string;
  /** Shown on the chip and in the insert menu. */
  label: string;
  /** Stand-in value for the preview. */
  sample: string;
  /** The same where Discord shows no mention, like on a banner. Only for a variable that is one. */
  plainSample?: string;
}

export const SERVER_VARIABLES: VariableDefinition[] = [
  { key: "server.name", label: "Server name", sample: "StreamWizard" },
  { key: "server.member_count", label: "Member count", sample: "1,204" },
];

export const MEMBER_VARIABLES: VariableDefinition[] = [
  { key: "member.mention", label: "Member mention", sample: "@Wumpus" },
  { key: "member.name", label: "Member name", sample: "Wumpus" },
];

/** What every feature with a member in context can offer. */
export const CORE_VARIABLES: VariableDefinition[] = [...SERVER_VARIABLES, ...MEMBER_VARIABLES];

/** For the texts above a go-live post and a recap. */
export const STREAM_VARIABLES: VariableDefinition[] = [
  { key: "streamer", label: "Streamer name", sample: "Wumpus" },
  { key: "title", label: "Stream title", sample: "First playthrough, no spoilers" },
  { key: "game", label: "Game or category", sample: "Elden Ring" },
  { key: "url", label: "Link to the channel", sample: "https://twitch.tv/wumpus" },
];

/** For the text above a clip. */
export const CLIP_VARIABLES: VariableDefinition[] = [
  { key: "streamer", label: "Streamer name", sample: "Wumpus" },
  { key: "title", label: "Clip title", sample: "He fell off again" },
  { key: "creator", label: "Who made the clip", sample: "Clyde" },
];

/** For a streamer's welcome message, about the member who just joined. */
export const WELCOME_VARIABLES: VariableDefinition[] = [
  { key: "user", label: "New member (mention)", sample: "@Wumpus", plainSample: "Wumpus" },
  { key: "name", label: "Name (no ping)", sample: "Wumpus" },
  { key: "username", label: "Username", sample: "wumpus_plays" },
  { key: "account_created", label: "Account made on", sample: "13 May 2019" },
  { key: "server", label: "Server name", sample: "Wumpus Wizards" },
  { key: "member_count", label: "Member count", sample: "1,204" },
  { key: "member_number", label: "Member number", sample: "1,204th" },
];

/** For a streamer's leave message, about the member who just left. No mention: nobody is pinged for leaving. */
export const LEAVE_VARIABLES: VariableDefinition[] = [
  { key: "name", label: "Their name (no ping)", sample: "Wumpus" },
  { key: "username", label: "Username", sample: "wumpus_plays" },
  { key: "account_created", label: "Account made on", sample: "13 May 2019" },
  { key: "server", label: "Server name", sample: "Wumpus Wizards" },
  { key: "member_count", label: "Member count", sample: "1,204" },
];

/** For a streamer's boost message, about the member who just boosted. */
export const BOOST_VARIABLES: VariableDefinition[] = [
  { key: "user", label: "Who boosted (mention)", sample: "@Wumpus", plainSample: "Wumpus" },
  { key: "name", label: "Name (no ping)", sample: "Wumpus" },
  { key: "username", label: "Username", sample: "wumpus_plays" },
  { key: "boost_count", label: "Number of boosts", sample: "14" },
  { key: "server", label: "Server name", sample: "Wumpus Wizards" },
  { key: "member_count", label: "Member count", sample: "1,204" },
];

/** For the message on somebody's birthday. */
export const BIRTHDAY_VARIABLES: VariableDefinition[] = [
  { key: "birthdays", label: "Whose birthday it is", sample: "@Wumpus and @Clyde", plainSample: "Wumpus and Clyde" },
  { key: "server", label: "Server name", sample: "Wumpus Wizards" },
];

export type VariableValues = Record<string, string>;

const DOTTED = /\[([a-z][a-z0-9_]*(?:\.[a-z0-9_]+)+)\](?!\()/g;
const DOTTED_OR_SHORT = /\[([a-z][a-z0-9_]*(?:\.[a-z0-9_]+)+)\](?!\()|\{([a-z][a-z0-9_]*)\}/g;

const isShort = (key: string): boolean => !key.includes(".");

/** What to type for a variable: [server.name] or {title}. */
export const placeholderFor = (key: string): string => (isShort(key) ? `{${key}}` : `[${key}]`);

/** The short form is only looked for when one of the feature's variables has a short name. */
const patternFor = (keys: readonly string[]): RegExp => (keys.some(isShort) ? DOTTED_OR_SHORT : DOTTED);

export type TextSegment = { type: "text"; value: string } | { type: "variable"; key: string; raw: string };

/** Splits text into plain runs and placeholders, in order. `keys` are the variables the feature has. */
export function tokenize(text: string, keys: readonly string[] = []): TextSegment[] {
  const segments: TextSegment[] = [];
  let cursor = 0;
  for (const match of text.matchAll(patternFor(keys))) {
    const index = match.index ?? 0;
    if (index > cursor) segments.push({ type: "text", value: text.slice(cursor, index) });
    segments.push({ type: "variable", key: match[1] ?? match[2] ?? "", raw: match[0] });
    cursor = index + match[0].length;
  }
  if (cursor < text.length) segments.push({ type: "text", value: text.slice(cursor) });
  return segments;
}

/** Placeholders without a value stay as typed, so a typo is visible in Discord instead of vanishing. */
export function replaceVariables(text: string, values: VariableValues): string {
  return tokenize(text, Object.keys(values))
    .map((segment) => {
      if (segment.type === "text") return segment.value;
      return Object.hasOwn(values, segment.key) ? values[segment.key] : segment.raw;
    })
    .join("");
}

/** Every text an element shows, for checks that look at all of it. */
export function elementTexts(element: MessageElement): string[] {
  if (element.type === "banner") return [element.text, element.subtitle ?? ""];
  if (element.type === "buttons") return element.buttons.map((button) => button.label);
  if (element.type === "roles") return [element.placeholder, ...element.roles.flatMap((role) => [role.label, role.description])];
  if (element.type === "foldout") return element.items.flatMap((item) => [item.label, item.description, item.text]);
  return [element.author?.name ?? "", element.title, element.description, element.footer, ...element.fields.flatMap((f) => [f.name, f.value])];
}

/** Placeholder keys used in the text that aren't in `allowed`. */
export function findUnknownVariables(text: string, allowed: readonly string[]): string[] {
  const known = new Set(allowed);
  const unknown = new Set<string>();
  for (const segment of tokenize(text, allowed)) {
    if (segment.type === "variable" && !known.has(segment.key)) unknown.add(segment.key);
  }
  return [...unknown];
}

/**
 * What Discord makes of a text: "rich" shows markdown and mentions, "title"
 * only markdown, "plain" neither.
 */
export type TextSpot = "rich" | "title" | "plain";

export type TextMap = (text: string, spot: TextSpot, element: MessageElement) => string;

function mapElementTexts(element: MessageElement, map: TextMap): MessageElement {
  const rich = (text: string) => map(text, "rich", element);
  const title = (text: string) => map(text, "title", element);
  const plain = (text: string) => map(text, "plain", element);
  if (element.type === "banner") return { ...element, text: plain(element.text), ...(element.subtitle !== undefined && { subtitle: plain(element.subtitle) }) };
  if (element.type === "buttons") return { ...element, buttons: element.buttons.map((button) => ({ ...button, label: plain(button.label) })) };
  if (element.type === "roles") {
    return {
      ...element,
      placeholder: plain(element.placeholder),
      roles: element.roles.map((role) => ({ ...role, label: plain(role.label), description: plain(role.description) })),
    };
  }
  if (element.type === "foldout") {
    return {
      ...element,
      items: element.items.map((item) => ({ ...item, label: plain(item.label), description: plain(item.description), text: rich(item.text) })),
    };
  }
  return {
    ...element,
    ...(element.author && { author: { ...element.author, name: plain(element.author.name) } }),
    title: title(element.title),
    description: rich(element.description),
    footer: plain(element.footer),
    fields: element.fields.map((field) => ({ ...field, name: title(field.name), value: rich(field.value) })),
  };
}

/** The message with every text run through `map`. */
export const mapMessageTexts = (message: BuiltMessage, map: TextMap): BuiltMessage => ({
  ...message,
  elements: message.elements.map((element) => mapElementTexts(element, map)),
});

/** Values come with their markdown escaped, which plain text would show as backslashes. A button keeps them, as it always did. */
const unescapeMarkdown = (text: string): string => text.replace(/\\([\p{P}\p{S}])/gu, "$1");

/** The message with every placeholder filled in. What the bot sends and what the preview shows. */
export function resolveMessage(message: BuiltMessage, values: VariableValues): BuiltMessage {
  const plainValues = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, unescapeMarkdown(value)]));
  return mapMessageTexts(message, (text, spot, element) =>
    replaceVariables(text, element.type !== "buttons" && spot === "plain" ? plainValues : values),
  );
}

/** The message with the example of every variable filled in, for a preview. A mention only where Discord shows one. */
export function fillSamples(message: BuiltMessage, variables: readonly VariableDefinition[]): BuiltMessage {
  const rich = sampleValues(variables);
  const others = Object.fromEntries(variables.map((v) => [v.key, v.plainSample ?? v.sample]));
  return mapMessageTexts(message, (text, spot) => replaceVariables(text, spot === "rich" ? rich : others));
}

export function sampleValues(variables: readonly VariableDefinition[]): VariableValues {
  return Object.fromEntries(variables.map((v) => [v.key, v.sample]));
}
