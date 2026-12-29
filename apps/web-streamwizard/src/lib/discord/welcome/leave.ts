import {
  type BannerDraft,
  banner,
  type BuiltMessage,
  builtMessageSchema,
  type ElementPreset,
  LEAVE_VARIABLES,
  type MessageIssue,
  MESSAGE_VERSION,
  parseBuiltMessage,
  type VariableDefinition,
  validateMessage,
} from "@repo/discord-message";
import { validateLeave } from "@repo/discord-message/welcome";
import { BANNER_GROUP } from "@/lib/discord/messages/starting-points";
import { type ExampleMember, filledVariables, LINK_PARTS, WELCOME_MAX_ELEMENTS } from "./message";
import { inTheme, type MemberTemplate } from "./templates";

/** What the leave message says until the streamer writes their own. Parsed, so it is in the order a saved one has. */
export const DEFAULT_LEAVE: BuiltMessage = builtMessageSchema.parse({
  version: MESSAGE_VERSION,
  themeId: "classic-blurple",
  elements: [{ id: "leave", type: "embed", title: "", description: "{name} left {server}. Thanks for hanging out.", color: 0x5865f2, fields: [], footer: "", picture: "member" }],
} satisfies BuiltMessage);

const THEIR_BANNER: BannerDraft = { ...banner("Bye {name}"), subtitle: "We're with {member_count} now", picture: "member" };

/** Finished leave messages to start from. */
export const LEAVE_TEMPLATES: readonly MemberTemplate[] = [
  { id: "text", label: "Short", description: "One line with their picture next to it.", message: DEFAULT_LEAVE },
  {
    id: "count",
    label: "With the member count",
    description: "Who left, and how many members are still here.",
    message: inTheme("classic-midnight", { description: "**{name}** left.", footer: "We're with {member_count} now" }),
  },
  {
    id: "banner",
    label: "Banner",
    description: "Their name and picture on a banner.",
    message: inTheme("classic-blurple", { description: "Thanks for hanging out, {name}." }, THEIR_BANNER),
  },
];

/** What can be added to the leave message. */
export const LEAVE_PRESETS: ElementPreset[] = [
  { id: "banner-name", group: BANNER_GROUP, label: "Name and picture", description: "Says bye by name, with their picture.", skeleton: "banner", draft: THEIR_BANNER },
  ...LINK_PARTS,
];

export const leaveVariables = (serverName: string, member?: ExampleMember): VariableDefinition[] => filledVariables(LEAVE_VARIABLES, serverName, member);

/** What only goes wrong with a long name filled in: the builder marks everything else itself. */
export function longLeaveIssues(message: BuiltMessage, serverName: string): MessageIssue[] {
  const marked = validateMessage(message, { maxElements: WELCOME_MAX_ELEMENTS, allowedVariables: LEAVE_VARIABLES.map(({ key }) => key) });
  return marked.length > 0 ? [] : validateLeave(message, serverName);
}

/** The message in the settings, or ours when none was saved. */
export const savedLeave = (saved: unknown): BuiltMessage => parseBuiltMessage(saved) ?? DEFAULT_LEAVE;
