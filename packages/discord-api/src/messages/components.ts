// The parts of a message, as Discord's REST API takes them: only what we send.
// Limits are Discord's (developers/components/reference). Whoever builds a
// message keeps to them; Discord refuses the whole message otherwise.

export const DiscordComponentType = {
  ActionRow: 1,
  Button: 2,
  StringSelect: 3,
  Section: 9,
  TextDisplay: 10,
  Thumbnail: 11,
  MediaGallery: 12,
  Separator: 14,
  Container: 17,
  Collapsible: 24,
} as const;

export const DiscordButtonStyle = { Primary: 1, Secondary: 2, Success: 3, Danger: 4, Link: 5 } as const;

/** The message flags a bot can set when it sends. Combine them with `|`. */
export const DiscordMessageFlag = {
  SuppressEmbeds: 1 << 2,
  /** No push or desktop notification, only the badge. */
  SuppressNotifications: 1 << 12,
  /** A message made of components only. It can't be taken off again: an edit keeps the style. */
  IsComponentsV2: 1 << 15,
} as const;

type ComponentType = typeof DiscordComponentType;

/** An emoji of Discord's own by `name`, or one of the server by `id`. */
export interface DiscordButtonEmoji {
  id?: string;
  name?: string;
  animated?: boolean;
}

export interface DiscordLinkButton {
  type: ComponentType["Button"];
  style: (typeof DiscordButtonStyle)["Link"];
  /** Up to 80 characters. */
  label: string;
  /** Up to 512 characters. */
  url: string;
  emoji?: DiscordButtonEmoji;
  disabled?: boolean;
}

/** A button the bot answers: a press arrives there with this `custom_id`. */
export interface DiscordActionButton {
  type: ComponentType["Button"];
  /** Any DiscordButtonStyle but Link. */
  style: number;
  /** Up to 80 characters. */
  label: string;
  /** 1 to 100 characters, and different for every button in the message. */
  custom_id: string;
  emoji?: DiscordButtonEmoji;
  disabled?: boolean;
}

export type DiscordButton = DiscordLinkButton | DiscordActionButton;

/** One line in a dropdown. */
export interface DiscordSelectOption {
  /** Up to 100 characters. */
  label: string;
  /** What a choice sends back: up to 100 characters, and different for every option. */
  value: string;
  /** Under the label, up to 100 characters. */
  description?: string;
  emoji?: DiscordButtonEmoji;
}

/** A dropdown the bot answers. */
export interface DiscordSelectMenu {
  type: ComponentType["StringSelect"];
  /** 1 to 100 characters, and different for every part of the message. */
  custom_id: string;
  /** 1 to 25. */
  options: DiscordSelectOption[];
  /** While nothing is picked, up to 150 characters. */
  placeholder?: string;
  /** How many can be picked: 0 to 25, and up to the number of options. Both are 1 when left out. */
  min_values?: number;
  max_values?: number;
}

/** Up to 5 buttons next to each other, or one dropdown. */
export interface DiscordActionRow {
  type: ComponentType["ActionRow"];
  components: DiscordButton[] | [DiscordSelectMenu];
}

/** Text with Markdown. Mentions in it ping by `allowed_mentions`, as in a normal message. */
export interface DiscordTextDisplay {
  type: ComponentType["TextDisplay"];
  content: string;
}

interface DiscordMedia {
  media: { url: string };
  /** Alt text, up to 1024 characters. */
  description?: string;
  spoiler?: boolean;
}

/** A small picture beside the text of a Section. */
export interface DiscordThumbnail extends DiscordMedia {
  type: ComponentType["Thumbnail"];
}

/** One to three texts with a picture or a button beside them. */
export interface DiscordSection {
  type: ComponentType["Section"];
  components: DiscordTextDisplay[];
  accessory: DiscordThumbnail | DiscordButton;
}

/** 1 to 10 pictures. */
export interface DiscordMediaGallery {
  type: ComponentType["MediaGallery"];
  items: DiscordMedia[];
}

export interface DiscordSeparator {
  type: ComponentType["Separator"];
  /** Shows a line; true when left out. */
  divider?: boolean;
  /** 1 is small (the default), 2 is large. */
  spacing?: 1 | 2;
}

type DiscordPlainComponent = DiscordActionRow | DiscordTextDisplay | DiscordSection | DiscordMediaGallery | DiscordSeparator;

/** One part people can open and close themselves. */
export interface DiscordCollapsibleItem {
  /** 1 to 100 characters, no Markdown. */
  label: string;
  /** Under the label, 1 to 100 characters, no Markdown. */
  description?: string;
  /** Open when the message arrives. */
  expanded?: boolean;
  /** At least one. */
  components: DiscordPlainComponent[];
}

/** 1 to 10 parts that fold out. Never inside another one. */
export interface DiscordCollapsible {
  type: ComponentType["Collapsible"];
  items: DiscordCollapsibleItem[];
}

/** A box around other parts, with an optional coloured edge. */
export interface DiscordContainer {
  type: ComponentType["Container"];
  components: (DiscordPlainComponent | DiscordCollapsible)[];
  /** RGB, e.g. 0x9146ff. */
  accent_color?: number;
  spoiler?: boolean;
}

/** What can stand at the top level of a new-style message. */
export type DiscordMessageComponent = DiscordPlainComponent | DiscordCollapsible | DiscordContainer;
