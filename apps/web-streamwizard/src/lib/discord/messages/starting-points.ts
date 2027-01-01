import {
  banner,
  BIRTHDAY_BUTTON_LABEL,
  BLANK_BANNER_PRESET,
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

const birthday: ButtonDraft = { kind: "birthday", label: BIRTHDAY_BUTTON_LABEL, style: "primary" };

const RULES_TEXT = [
  "1. Be kind. No harassment, hate speech or personal attacks.",
  "2. No spam, and no self-promo outside the channel for it.",
  "3. Keep it safe for work.",
  "4. Stay on topic. Each channel says what it's for.",
  "5. Mods have the last word. Something wrong? Tell them.",
].join("\n");

const RULES = textBlock("Rules", RULES_TEXT);

const HELLO = textBlock("Good to have you in [server.name]", "This is where we hang out between streams. Read the rules, then come say hi.");

const ROLES = textBlock("Pick your roles", "Press a button to get the role. Press it again to take it off.");

export const STARTING_POINT_IDS = ["rules", "links", "roles", "birthdays", "announcement", "blank"] as const;
export type StartingPointId = (typeof STARTING_POINT_IDS)[number];

export interface StartingPoint {
  id: StartingPointId;
  label: string;
  description: string;
  /** What the message is called in the list. */
  name: string;
  elements: ElementDraft[];
}

export const STARTING_POINTS: readonly StartingPoint[] = [
  {
    id: "rules",
    label: "Rules",
    description: "A welcome and your rules, each under a banner.",
    name: "Rules",
    // The rules come last: the button to agree to them goes under the message.
    elements: [
      banner("Welcome"),
      HELLO,
      banner("Rules"),
      // The banner is its title.
      textBlock("", RULES_TEXT),
    ],
  },
  {
    id: "links",
    label: "Links",
    description: "Buttons to everywhere else you are.",
    name: "Links",
    elements: [
      textBlock("Find me here", "Live on Twitch, and in a few other places too."),
      buttonRow(link("YouTube", "https://youtube.com/@your-channel"), link("Instagram", "https://instagram.com/your-name")),
    ],
  },
  {
    id: "roles",
    label: "Pick your roles",
    description: "Members press a button to get a role, and press it again to lose it.",
    name: "Pick your roles",
    elements: [ROLES, buttonRow(role("Stream alerts"), role("Events"))],
  },
  {
    id: "birthdays",
    label: "Birthdays",
    description: "A button to fill in your birthday.",
    name: "Birthdays",
    elements: [
      textBlock("When is your birthday?", "Add the day and the month, and we'll celebrate it here. Changed your mind? Use `/birthday remove`."),
      buttonRow(birthday),
    ],
  },
  {
    id: "announcement",
    label: "Announcement",
    description: "One piece of news: what happens, when and where.",
    name: "Announcement",
    elements: [
      textBlock("Something new is coming", "Say what happens, when, and what people should do.\n\n**When:** Saturday at 20:00\n**Where:** on stream"),
    ],
  },
  {
    id: "blank",
    label: "Start empty",
    description: "One block of text. You write the rest.",
    name: "New message",
    elements: [textBlock("Title", "Write your message here.")],
  },
];

export function startingPoint(id: StartingPointId): StartingPoint {
  const start = STARTING_POINTS.find((point) => point.id === id);
  if (!start) throw new Error(`No starting point "${id}"`);
  return start;
}

/** What a new message can start from. The rules have a page of their own. */
export const NEW_MESSAGE_IDS = ["links", "roles", "birthdays", "announcement", "blank"] as const satisfies readonly StartingPointId[];

/** A fresh message, with ids of its own. */
export function startMessage(id: StartingPointId): { name: string; message: BuiltMessage } {
  const { name, elements } = startingPoint(id);
  return { name, message: createMessage(elements) };
}

const wordBanner = (word: string): ElementPreset => ({
  id: `banner-${word.toLowerCase()}`,
  label: word,
  description: `A picture that says ${word}.`,
  skeleton: "banner",
  draft: banner(word),
});

const BANNERS: ElementPreset[] = [
  ...["Welcome", "Rules", "Links", "Mods"].map(wordBanner),
  { ...BLANK_BANNER_PRESET, label: "Empty", description: "Your own words or your own picture." },
];

const TEXT_AND_BUTTONS: ElementPreset[] = [
  { ...BLANK_EMBED_PRESET, label: "Text", description: "A block with a title, text and a coloured line." },
  {
    id: "buttons",
    label: "Buttons",
    description: "Open a link, or give a role.",
    skeleton: "buttons",
    draft: { type: "buttons", buttons: [link("Watch on Twitch", "https://twitch.tv/your-channel")] },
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
    id: "role-menu",
    label: "Role dropdown",
    description: "A list to pick roles from, up to 25.",
    skeleton: "menu",
    draft: {
      type: "roles",
      placeholder: "Pick your roles",
      onlyOne: false,
      roles: ["Stream alerts", "Events"].map((label) => ({ roleId: "", label, description: "", emoji: "" })),
    },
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

const inGroup = (group: string, presets: ElementPreset[]): ElementPreset[] => presets.map((preset) => ({ ...preset, group }));

export const BANNER_GROUP = "Banners";

/** What can be added in the builder. */
export const MESSAGE_PARTS: ElementPreset[] = [...inGroup(BANNER_GROUP, BANNERS), ...inGroup("Text and buttons", TEXT_AND_BUTTONS)];
