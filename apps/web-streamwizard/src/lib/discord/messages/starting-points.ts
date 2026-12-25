import {
  BLANK_EMBED_PRESET,
  type BuiltMessage,
  type ButtonDraft,
  createMessage,
  DEFAULT_EMBED_COLOR,
  type ElementDraft,
  type ElementPreset,
  type EmbedDraft,
  FOLDOUT_PRESET,
} from "@repo/discord-message";

// What a new message starts from, and what can be added to one. Only first
// drafts: the streamer changes every word of it.

const textBlock = (title: string, description: string): EmbedDraft => ({
  type: "embed",
  title,
  description,
  color: DEFAULT_EMBED_COLOR,
  fields: [],
  footer: "",
});

const buttonRow = (...buttons: ButtonDraft[]): ElementDraft => ({ type: "buttons", buttons });
const link = (label: string, url: string): ButtonDraft => ({ kind: "link", label, url });
/** Without a role: which one is theirs to pick. */
const role = (label: string): ButtonDraft => ({ kind: "role", label, roleId: "", style: "primary" });

const RULES = textBlock(
  "Rules",
  [
    "1. Be kind. No harassment, hate speech or personal attacks.",
    "2. No spam, and no self-promo outside the channel for it.",
    "3. Keep it safe for work.",
    "4. Stay on topic. Each channel says what it's for.",
    "5. Mods have the last word. Something wrong? Tell them.",
  ].join("\n"),
);

const ROLES = textBlock("Pick your roles", "Press a button to get the role. Press it again to take it off.");

export const STARTING_POINT_IDS = ["rules", "links", "roles", "announcement", "blank"] as const;
export type StartingPointId = (typeof STARTING_POINT_IDS)[number];

export interface StartingPoint {
  id: StartingPointId;
  label: string;
  description: string;
  /** What the message is called in the list. */
  name: string;
  /** `channelUrl`: their own Twitch channel. */
  elements: (channelUrl: string) => ElementDraft[];
}

export const STARTING_POINTS: readonly StartingPoint[] = [
  {
    id: "rules",
    label: "Rules",
    description: "What is and isn't okay in your server, as a short list.",
    name: "Rules",
    elements: () => [RULES],
  },
  {
    id: "links",
    label: "Links",
    description: "Buttons to your Twitch channel and everywhere else you are.",
    name: "Links",
    elements: (channelUrl) => [
      textBlock("Find me here", "Live on Twitch, and in a few other places too."),
      buttonRow(link("Twitch", channelUrl), link("YouTube", "https://youtube.com/@your-channel"), link("Instagram", "https://instagram.com/your-name")),
    ],
  },
  {
    id: "roles",
    label: "Pick your roles",
    description: "Members press a button to get a role, and press it again to lose it.",
    name: "Pick your roles",
    elements: () => [ROLES, buttonRow(role("Stream alerts"), role("Events"))],
  },
  {
    id: "announcement",
    label: "Announcement",
    description: "One piece of news with a button to read more or watch.",
    name: "Announcement",
    elements: (channelUrl) => [
      textBlock("Something new is coming", "Say what happens, when, and what people should do.\n\n**When:** Saturday at 20:00\n**Where:** on stream"),
      buttonRow(link("Watch on Twitch", channelUrl)),
    ],
  },
  {
    id: "blank",
    label: "Start empty",
    description: "One block of text. You write the rest.",
    name: "New message",
    elements: () => [textBlock("Title", "Write your message here.")],
  },
];

/** Where links go while we don't know the address of their channel. */
export const PLACEHOLDER_CHANNEL = "https://twitch.tv/your-channel";

/** Their channel's address. A name in another script says nothing about it. */
export const channelUrlOf = (twitchName: string | null): string =>
  twitchName && /^\w+$/.test(twitchName) ? `https://twitch.tv/${twitchName.toLowerCase()}` : PLACEHOLDER_CHANNEL;

/** A fresh message, with ids of its own. */
export function startMessage(id: StartingPointId, channelUrl: string): { name: string; message: BuiltMessage } {
  const start = STARTING_POINTS.find((point) => point.id === id);
  if (!start) throw new Error(`No starting point "${id}"`);
  return { name: start.name, message: createMessage(start.elements(channelUrl)) };
}

/** What can be added in the builder. */
export const MESSAGE_PARTS: ElementPreset[] = [
  { ...BLANK_EMBED_PRESET, label: "Text", description: "A block with a title, text and a coloured line." },
  {
    id: "buttons",
    label: "Buttons",
    description: "Open a link, or give a role.",
    skeleton: "buttons",
    draft: { type: "buttons", buttons: [link("Watch on Twitch", PLACEHOLDER_CHANNEL)] },
  },
  { ...FOLDOUT_PRESET, description: "Questions or details people click to read." },
  { id: "rules", label: "Rules", description: "A numbered list to change.", skeleton: "list", draft: RULES },
  {
    id: "roles",
    label: "Role buttons",
    description: "People pick their own roles.",
    skeleton: "buttons",
    draft: { type: "buttons", buttons: [role("Stream alerts"), role("Events")] },
  },
  {
    id: "columns",
    label: "Two columns",
    description: "Short texts next to each other.",
    skeleton: "columns",
    draft: {
      ...textBlock("Good to know", ""),
      fields: [
        { name: "When I stream", value: "Tuesday and Friday at 20:00", inline: true },
        { name: "What I play", value: "Whatever chat votes for", inline: true },
      ],
    },
  },
];
