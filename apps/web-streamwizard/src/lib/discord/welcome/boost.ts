import {
  type BannerDraft,
  banner,
  BOOST_VARIABLES,
  type BuiltMessage,
  builtMessageSchema,
  type ElementPreset,
  type MessageIssue,
  MESSAGE_VERSION,
  parseBuiltMessage,
  type VariableDefinition,
  validateMessage,
} from "@repo/discord-message";
import { validateBoost } from "@repo/discord-message/welcome";
import { BANNER_GROUP } from "@/lib/discord/messages/starting-points";
import { type ExampleMember, filledVariables, LINK_PARTS, WELCOME_MAX_ELEMENTS } from "./message";
import { inTheme, type MemberTemplate } from "./templates";

const THEIR_BANNER: BannerDraft = { ...banner("{name} boosted"), subtitle: "That makes {boost_count} boosts", picture: "member" };

/** What the boost message says until the streamer writes their own. Parsed, so it is in the order a saved one has. */
export const DEFAULT_BOOST: BuiltMessage = builtMessageSchema.parse({
  version: MESSAGE_VERSION,
  themeId: "classic-blurple",
  elements: [
    { id: "banner", ...THEIR_BANNER },
    { id: "boost", type: "embed", title: "", description: "{user}, thank you for boosting {server}.", color: 0x5865f2, fields: [], footer: "" },
  ],
} satisfies BuiltMessage);

/** Finished boost messages to start from. */
export const BOOST_TEMPLATES: readonly MemberTemplate[] = [
  { id: "banner", label: "Banner", description: "Their name and picture on a banner, with a thank you.", message: DEFAULT_BOOST },
  {
    id: "text",
    label: "Text only",
    description: "One line with their picture, and the number of boosts.",
    message: inTheme("classic", { description: "{user} just boosted the server. Thank you!", footer: "{boost_count} boosts", picture: "member" }),
  },
];

/** What can be added to the boost message. */
export const BOOST_PRESETS: ElementPreset[] = [
  { id: "banner-name", group: BANNER_GROUP, label: "Name and picture", description: "Thanks them by name, with their picture.", skeleton: "banner", draft: THEIR_BANNER },
  ...LINK_PARTS,
];

export const boostVariables = (serverName: string, member?: ExampleMember): VariableDefinition[] => filledVariables(BOOST_VARIABLES, serverName, member);

/** What only goes wrong with a long name filled in: the builder marks everything else itself. */
export function longBoostIssues(message: BuiltMessage, serverName: string): MessageIssue[] {
  const marked = validateMessage(message, { maxElements: WELCOME_MAX_ELEMENTS, allowedVariables: BOOST_VARIABLES.map(({ key }) => key) });
  return marked.length > 0 ? [] : validateBoost(message, serverName);
}

/** The message in the settings, or ours when none was saved. */
export const savedBoost = (saved: unknown): BuiltMessage => parseBuiltMessage(saved) ?? DEFAULT_BOOST;
