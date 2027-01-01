import type { BuiltMessage, ButtonActionKey, ElementPreset, PictureKey, ThemeDefinition, VariableDefinition } from "@repo/discord-message";

// The builder knows nothing about the feature it sits in. Everything that
// differs per use (presets, variables, themes, limits, gating, uploads)
// arrives through these props.

/** Set on a preset or theme to show it with a badge and keep it from being picked, e.g. "Premium". */
/** Asks for a picture. Gets what makes an upload the right size, and gives its public https URL, or null when they changed their mind. */
export type PickImage = (prepare: (file: File) => Promise<File>) => Promise<string | null>;

export interface Lockable {
  locked?: string;
}

export type BuilderPreset = ElementPreset & Lockable;

export type BuilderTheme = ThemeDefinition & Lockable & { imageUrl: string };

/**
 * What a button may do besides opening a link. Roles and workflows are only
 * offered when the app passes them, an empty list included: the form then says
 * there is nothing to pick yet.
 */
export interface ButtonChoices {
  /** Which of BUTTON_ACTIONS. All of them when left out, none with []. */
  actions?: readonly ButtonActionKey[];
  /** Roles a button or a dropdown can give. Pass only the ones the bot may give. */
  roles?: readonly { id: string; name: string }[];
  /** Names of buttons that workflows here start on. */
  workflows?: readonly string[];
  /** Members can fill in their birthday here. */
  birthdays?: boolean;
}

/** A picture the bot can put on a banner or in a text block. `url` is what the preview shows: an example for one that differs per member. */
export interface PictureChoice {
  key: PictureKey;
  label: string;
  url?: string;
  /** Why it can't be picked now, with what to do about it: "Your server doesn't have an icon yet." It goes without `url` then. */
  missing?: string;
}

/** A finished message to start from. */
export interface BuilderTemplate {
  id: string;
  label: string;
  description: string;
  message: BuiltMessage;
}

export interface MessageBuilderProps {
  value: BuiltMessage;
  /** Called with the whole next message on every edit. The builder keeps no copy of its own. */
  onChange: (next: BuiltMessage) => void;
  /** Cards in the "Add element" menu, in order. */
  presets: BuilderPreset[];
  /** Placeholders this feature can fill. Anything else typed as [x.y] is flagged, and {x} too when one of these has a short name. */
  variables: VariableDefinition[];
  /** What buttons can do here. Links and every action when left out. */
  buttonChoices?: ButtonChoices;
  /** Whose picture a banner and a text block can show. None when left out. */
  pictures?: readonly PictureChoice[];
  /** Every theme a banner may resolve to. Needs the default theme at least when the feature has banners. */
  themes: BuilderTheme[];
  /** Hide the themes where themes don't fit. Banners then use the default theme or an upload. */
  themePanel?: boolean;
  /** Who the preview message is from. */
  bot: { name: string; avatarUrl?: string | null };
  /** What makes the bot post this, shown above the message: "Wumpus joins your server". For a message that goes out more than once. */
  cause?: string;
  /** Shows a window with these to pick from. The one that is picked replaces the whole message. */
  templates?: readonly BuilderTemplate[];
  /** Shown under the message, about the message. */
  notes?: React.ReactNode;
  /** Shows "Reset to default" when set. */
  onReset?: () => void;
  /** Stores the file and resolves to its public https URL. Leave out to turn uploads off. */
  onUploadImage?: (file: File) => Promise<string>;
  /** Opens the app's own window to upload a picture or pick one. Without it there is a button that only uploads. */
  onPickImage?: PickImage;
  /** Called when a locked preset or theme is clicked, e.g. to open an upgrade page. */
  onLockedClick?: (item: BuilderPreset | BuilderTheme) => void;
  /** Set where an empty message is a valid choice. Shown in place of the "add something" prompt, and the empty-message error stays away. */
  emptyText?: string;
  /** One embed and nothing else: no banners, no add menu, no reordering. */
  singleEmbed?: boolean;
  maxElements?: number;
  disabled?: boolean;
}
