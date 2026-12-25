import {
  type BuiltMessage,
  BUTTONS_PRESET,
  BLANK_EMBED_PRESET,
  DEFAULT_THEME_ID,
  type ElementPreset,
  FOLDOUT_PRESET,
  mapMessageTexts,
  MESSAGE_VERSION,
  parseBuiltMessage,
  type MessageIssue,
  tokenize,
  updateElement,
  validateMessage,
  type VariableDefinition,
  WELCOME_VARIABLES,
} from "@repo/discord-message";
import { validateWelcome } from "@repo/discord-message/welcome";

/** Everybody who joins sees it, so it stays short. */
export const WELCOME_MAX_ELEMENTS = 5;

/** What the welcome message says until the streamer writes their own. The color is the one of Discord's own messages (docs/branding.md). */
export const DEFAULT_WELCOME: BuiltMessage = {
  version: MESSAGE_VERSION,
  themeId: DEFAULT_THEME_ID,
  elements: [
    {
      id: "welcome",
      type: "embed",
      title: "Welcome to {server}",
      description: "Hey {user}, good to have you here. Say hi and tell us what you're playing.",
      color: 0x5865f2,
      fields: [],
      footer: "",
    },
  ],
};

/** What can be added to the message. */
export const WELCOME_PRESETS: ElementPreset[] = [
  { ...BLANK_EMBED_PRESET, label: "Embed", description: "Another card with a title and text." },
  { ...FOLDOUT_PRESET, description: "Rules or questions that new members click to read." },
  { ...BUTTONS_PRESET, label: "Links", description: "Buttons that open a web address." },
];

const VARIABLE_KEYS = WELCOME_VARIABLES.map((variable) => variable.key);

/** The variables, with this server's own name in the preview. */
export const welcomeVariables = (serverName: string): VariableDefinition[] =>
  WELCOME_VARIABLES.map((variable) => (variable.key === "server" ? { ...variable, sample: serverName } : variable));

/**
 * What only goes wrong with a long name filled in. The builder marks everything
 * else itself, so as long as it has something to mark this gives nothing.
 */
export function longNameIssues(message: BuiltMessage, serverName: string): MessageIssue[] {
  const marked = validateMessage(message, { maxElements: WELCOME_MAX_ELEMENTS, allowedVariables: VARIABLE_KEYS });
  return marked.length > 0 ? [] : validateWelcome(message, serverName);
}

/** Whether the new member gets a ping: only when {user} is somewhere Discord shows mentions, so not in a title or footer. */
export function pingsNewMember(message: BuiltMessage): boolean {
  let pings = false;
  mapMessageTexts(message, (text, spot) => {
    pings ||= spot === "rich" && tokenize(text, VARIABLE_KEYS).some((part) => part.type === "variable" && part.key === "user");
    return text;
  });
  return pings;
}

/** Whether the bot puts the member's name above the message: when the first part that pings them is a card. */
export const nameGoesAbove = (message: BuiltMessage): boolean =>
  message.elements.find((element) => pingsNewMember({ ...message, elements: [element] }))?.type === "embed";

/** The message with {user} in front of the first embed's text. The same message when it has no embed. */
export function withPing(message: BuiltMessage): BuiltMessage {
  const embed = message.elements.find((element) => element.type === "embed");
  return embed ? updateElement(message, embed.id, { description: embed.description ? `{user} ${embed.description}` : "{user}" }) : message;
}

/** The message in the settings, or ours when none was saved. One we can't read counts as none, as it does for the bot. */
export const savedWelcome = (saved: unknown): BuiltMessage => parseBuiltMessage(saved) ?? DEFAULT_WELCOME;
