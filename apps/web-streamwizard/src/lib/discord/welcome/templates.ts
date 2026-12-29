import { type BannerDraft, banner, type BuiltMessage, createMessage, type EmbedDraft, getTheme } from "@repo/discord-message";
import { DEFAULT_WELCOME } from "./message";

// Finished join messages to start from. Each says {user} in its text, so the
// new member gets a ping, and none names a channel: we don't know theirs.

/** A finished message about one member. */
export interface MemberTemplate {
  id: string;
  label: string;
  description: string;
  message: BuiltMessage;
}

/** Their name and picture come from Discord when they join. */
const aboutThem = (text: string, rest: Partial<BannerDraft> = {}): BannerDraft => ({ ...banner(text), picture: "member", ...rest });

/** A message in one theme, with its text block in the color of that theme. */
export function inTheme(themeId: string, block: Partial<EmbedDraft>, top?: BannerDraft): BuiltMessage {
  const text: EmbedDraft = { type: "embed", title: "", description: "", color: getTheme(themeId).accent, fields: [], footer: "", ...block };
  return createMessage(top ? [top, text] : [text], themeId);
}

export const WELCOME_TEMPLATES: readonly MemberTemplate[] = [
  {
    id: "classic",
    label: "Classic",
    description: "Their name and picture on a banner, with a short hello.",
    message: DEFAULT_WELCOME,
  },
  {
    id: "card",
    label: "Welcome card",
    description: "A tall banner with their picture on top.",
    message: inTheme(
      "classic-midnight",
      { description: "{user}, glad you made it. Grab a seat and say hi." },
      aboutThem("{name}", { subtitle: "Welcome to {server}", tall: true }),
    ),
  },
  {
    id: "first-steps",
    label: "First steps",
    description: "Three things to do first, so nobody has to ask.",
    message: inTheme(
      "lofi-dusk",
      {
        title: "Start here",
        description: "Hey {user}, good to have you here. Three things to do first:",
        fields: [
          { name: "1. Read the rules", value: "They're short.", inline: false },
          { name: "2. Say hi", value: "Tell us what you play and how you found us.", inline: false },
          { name: "3. Turn on stream alerts", value: "Then you know when we go live.", inline: false },
        ],
      },
      aboutThem("Hey {name}", { subtitle: "Welcome to {server}" }),
    ),
  },
  {
    id: "between-streams",
    label: "Between streams",
    description: "Purple, with their picture next to the text.",
    message: inTheme(
      "classic",
      {
        title: "Welcome to {server}",
        description: "Hey {user}, this is where we hang out between streams. Tell us what you play and stick around.",
        picture: "member",
      },
      banner("Welcome"),
    ),
  },
  {
    id: "arcade",
    label: "New player",
    description: "For a gaming server. Every member gets a player number.",
    message: inTheme(
      "gaming-arcade",
      { description: "{user} just spawned in. Tell us what you play and find a team." },
      aboutThem("Player {member_count}", { subtitle: "{name} joined the game", frame: { shape: "square" } }),
    ),
  },
  {
    id: "text",
    label: "Text only",
    description: "Small and quiet, for a server where many people join.",
    message: inTheme(
      "classic-blurple",
      { author: { name: "{name} joined", picture: "member" }, description: "Good to have you in {server}, {user}.", footer: "You're our {member_number} member" },
    ),
  },
];
