import {
  banner,
  type BannerDraft,
  builtMessageSchema,
  type BuiltMessage,
  type ElementPreset,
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
import { fillWelcomeText, validateWelcome, type WelcomeFacts } from "@repo/discord-message/welcome";
import { serverIconChoice } from "@/lib/discord/server-icon";
import { BANNER_GROUP, MESSAGE_PARTS } from "@/lib/discord/messages/starting-points";

/** Of a join message and a leave message. Everybody in the channel sees them, so they stay short. */
export const WELCOME_MAX_ELEMENTS = 5;

const THEIR_BANNER: BannerDraft = {
  ...banner("Welcome {user}"),
  subtitle: "You're our {member_number} member",
  picture: "member",
};

/** What the welcome message says until the streamer writes their own. Blurple, like Discord's own messages (docs/branding.md). Parsed, so it is in the order a saved one has. */
export const DEFAULT_WELCOME: BuiltMessage = builtMessageSchema.parse({
  version: MESSAGE_VERSION,
  themeId: "classic-blurple",
  elements: [
    { id: "banner", ...THEIR_BANNER },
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
} satisfies BuiltMessage);

const THEIR_NAME: ElementPreset = {
  id: "banner-name",
  group: BANNER_GROUP,
  label: "Name and picture",
  description: "Welcomes them by name, with their picture.",
  skeleton: "banner",
  draft: THEIR_BANNER,
};

const WELCOME_CARD: ElementPreset = {
  id: "welcome-card",
  group: BANNER_GROUP,
  label: "Welcome card",
  description: "A tall one: their picture on top, their name under it.",
  skeleton: "banner",
  draft: { ...THEIR_BANNER, tall: true },
};

/** What can be added to a message about one member: the same as to any other, but its buttons only open a link. */
export const LINK_PARTS: ElementPreset[] = MESSAGE_PARTS.filter(({ id }) => id !== "roles" && id !== "role-menu").map((preset) =>
  preset.id === "buttons" ? { ...preset, label: "Link buttons", description: "Buttons that open a web address." } : preset,
);

/** What can be added to the join message. */
export const WELCOME_PRESETS: ElementPreset[] = [WELCOME_CARD, THEIR_NAME, ...LINK_PARTS];

const VARIABLE_KEYS = WELCOME_VARIABLES.map((variable) => variable.key);

/** Who the preview is about. */
export type ExampleMember = Omit<WelcomeFacts, "serverName" | "memberCount"> & { avatarUrl: string };

/** Discord's mascot, for when we don't know the streamer's own account. */
export const WUMPUS: ExampleMember = {
  userId: "0",
  userName: "Wumpus",
  accountName: "wumpus_plays",
  accountCreated: Date.UTC(2019, 4, 13),
  avatarUrl: "https://cdn.discordapp.com/embed/avatars/0.png",
};

/** The variables, with this server's name and that member in the preview, written the way the bot does. */
export const welcomeVariables = (serverName: string, member?: ExampleMember) => filledVariables(WELCOME_VARIABLES, serverName, member);

export function filledVariables(variables: VariableDefinition[], serverName: string, member: ExampleMember = WUMPUS): VariableDefinition[] {
  const facts = { ...member, serverName, memberCount: 1204, boostCount: 14 };
  return variables.map((variable) => {
    const sample = fillWelcomeText(`{${variable.key}}`, facts, "plain");
    return variable.key === "user" ? { ...variable, sample: `@${sample}`, plainSample: sample } : { ...variable, sample };
  });
}

/** The pictures a banner and a text block can show. */
export const welcomePictures = (serverIcon: string | null, member: ExampleMember = WUMPUS) => [
  { key: "member" as const, label: "Their profile picture", url: member.avatarUrl },
  serverIconChoice(serverIcon),
];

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
