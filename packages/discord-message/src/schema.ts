import { z } from "zod";
import { BUTTON_STYLES } from "./buttons";
import { LAYOUT_ALIGN, LAYOUT_DIRECTIONS, LAYOUT_GAP, LAYOUT_JUSTIFY, TEXT_ALIGNS } from "./lettering/layout";
import {
  BACKDROP_FLOWS,
  BANNER_EFFECTS,
  BANNER_FONTS,
  BORDER_WIDTHS,
  EFFECT_STRENGTH,
  FRAME_EFFECTS,
  FRAME_LINES,
  FRAME_SHAPES,
  FRAME_SIZE,
  MAX_DIM,
  SHADOW_SIDES,
  SUBTITLE_SIZE,
  TEXT_SIZE,
  TEXT_SPACING,
} from "./lettering/style";

// The stored shape of a message an admin designed in the builder. web-admin
// writes it, the bot sends it, and both validate it with the same limits, so
// nothing here may depend on discord.js, React or an env.

export const MESSAGE_VERSION = 1;

/** Used when the message has no theme picked, and when themes are off. */
export const DEFAULT_THEME_ID = "classic";

const idSchema = z.string().min(1).max(64);

// Structural caps only, far above Discord's own limits: they stop a hostile
// payload from bloating the row. The real limits live in limits.ts, where they
// produce errors an admin can read.
const text = (max: number) => z.string().max(max);

/** Pictures the bot looks up when it posts: of the member it is about, and the icon of the server. */
export const PICTURES = ["member", "server"] as const;

/** An uploaded image that overrides the message theme for one banner. */
export const bannerImageSchema = z.object({
  url: z.string().url().max(2048).startsWith("https://"),
});

/** A picture on a banner or in an embed: one the bot looks up, or an upload. */
export const messagePictureSchema = z.union([z.enum(PICTURES), bannerImageSchema]);

/** 0xRRGGBB. */
const colorSchema = z.number().int().min(0).max(0xffffff);
const percent = ({ min, max }: { min: number; max: number }) => z.number().int().min(min).max(max).optional();

export const bannerElementSchema = z.object({
  id: idSchema,
  type: z.literal("banner"),
  /** The banner's words: the image's alt text, and written on the image with `drawText`. */
  text: text(400),
  /** A smaller line under it. */
  subtitle: text(400).optional(),
  /** Missing on banners from before words could be on them: those stay as they were. */
  drawText: z.boolean().optional(),
  /** `null` follows the message theme. */
  image: bannerImageSchema.nullable(),
  /** Drawn on it, round, in front of the words. */
  picture: messagePictureSchema.optional(),
  /** How its words look. What is left out follows the theme. */
  style: z
    .object({
      font: z.enum(BANNER_FONTS).optional(),
      color: colorSchema.optional(),
      colorEnd: colorSchema.optional(),
      subtitleColor: colorSchema.optional(),
      effect: z.enum(BANNER_EFFECTS).optional(),
      effectColor: colorSchema.optional(),
      strength: percent(EFFECT_STRENGTH),
      shadowSide: z.enum(SHADOW_SIDES).optional(),
      size: percent(TEXT_SIZE),
      subtitleSize: percent(SUBTITLE_SIZE),
      spacing: percent(TEXT_SPACING),
    })
    .optional(),
  /** How `picture` looks. */
  frame: z
    .object({
      shape: z.enum(FRAME_SHAPES).optional(),
      size: percent(FRAME_SIZE),
      line: z.boolean().optional(),
      lineWidth: z.enum(FRAME_LINES).optional(),
      color: colorSchema.optional(),
      effect: z.enum(FRAME_EFFECTS).optional(),
      effectColor: colorSchema.optional(),
    })
    .optional(),
  /** Where the words and `picture` are. */
  layout: z
    .object({
      direction: z.enum(LAYOUT_DIRECTIONS).optional(),
      justify: z.enum(LAYOUT_JUSTIFY).optional(),
      align: z.enum(LAYOUT_ALIGN).optional(),
      gap: percent(LAYOUT_GAP),
      textAlign: z.enum(TEXT_ALIGNS).optional(),
    })
    .optional(),
  /** What is behind the words. Its colours win over `image` and the theme. */
  backdrop: z
    .object({
      colors: z.array(colorSchema).min(1).max(2).optional(),
      flow: z.enum(BACKDROP_FLOWS).optional(),
      dim: percent({ min: 0, max: MAX_DIM }),
      dimColor: colorSchema.optional(),
      border: z.object({ color: colorSchema, width: z.enum(BORDER_WIDTHS) }).optional(),
    })
    .optional(),
  /** Almost twice as high. A picture that moves stays as it is. */
  tall: z.boolean().optional(),
});

export const embedFieldSchema = z.object({
  id: idSchema,
  name: text(1024),
  value: text(4096),
  inline: z.boolean(),
  /** Starts a new row, where Discord would put it behind the one before it. See fields.ts. */
  newRow: z.boolean().optional(),
});

export const embedElementSchema = z.object({
  id: idSchema,
  type: z.literal("embed"),
  /** A small line above the title, with a round picture in front of it. */
  author: z.object({ name: text(1024), picture: messagePictureSchema.optional() }).optional(),
  title: text(1024),
  description: text(16384),
  color: colorSchema,
  fields: z.array(embedFieldSchema).max(50),
  footer: text(8192),
  /** A small round one in front of the footer. */
  footerPicture: messagePictureSchema.optional(),
  /** A small one in the top right corner. */
  picture: messagePictureSchema.optional(),
  /** A large one under the text. */
  image: messagePictureSchema.optional(),
});

const buttonBase = { id: idSchema, label: text(400) };

export const messageButtonSchema = z.discriminatedUnion("kind", [
  /** Opens a web address. */
  z.object({ ...buttonBase, kind: z.literal("link"), url: text(2048) }),
  /** Runs one of BUTTON_ACTIONS (buttons.ts) in the bot. */
  z.object({ ...buttonBase, kind: z.literal("action"), action: z.string().max(64), style: z.enum(BUTTON_STYLES) }),
  /** Gives the member who presses it a role, or takes it off again. Empty until one is picked. */
  z.object({ ...buttonBase, kind: z.literal("role"), roleId: z.string().max(32), style: z.enum(BUTTON_STYLES) }),
  /** Starts the workflows that listen for a button with this name. Empty until one is picked. */
  z.object({ ...buttonBase, kind: z.literal("workflow"), name: z.string().max(100), style: z.enum(BUTTON_STYLES) }),
  /** Opens the form to fill in your birthday. Only in a streamer's server. */
  z.object({ ...buttonBase, kind: z.literal("birthday"), style: z.enum(BUTTON_STYLES) }),
]);

/** One row of buttons. It sits under the embeds right before it, or stands alone as a message of its own. */
export const buttonsElementSchema = z.object({
  id: idSchema,
  type: z.literal("buttons"),
  buttons: z.array(messageButtonSchema).max(25),
  /** Of the roles its buttons give, somebody keeps only the one they pressed last. */
  onlyOne: z.boolean().optional(),
});

/** One line in a role dropdown. */
export const menuRoleSchema = z.object({
  id: idSchema,
  /** Empty until one is picked. */
  roleId: z.string().max(32),
  label: text(400),
  /** A small text under the label. */
  description: text(400),
  /** A standard emoji, or one of the server as <:name:id>. Empty is none. */
  emoji: text(64),
});

/** A dropdown members pick their own roles from. It takes the place of a row of buttons. */
export const roleMenuElementSchema = z.object({
  id: idSchema,
  type: z.literal("roles"),
  /** What it says while nothing is picked. */
  placeholder: text(600),
  /** Picking another role takes the one before it off. */
  onlyOne: z.boolean(),
  roles: z.array(menuRoleSchema).max(50),
});

export const foldoutItemSchema = z.object({
  id: idSchema,
  /** The line members click. Plain text, like the description under it. */
  label: text(1024),
  description: text(1024),
  /** What folds out. */
  text: text(16384),
  /** Open when the message is first shown. */
  expanded: z.boolean(),
});

/** Parts members click to read, for text only some of them need. A message of its own in Discord, with the buttons right after it. */
export const foldoutElementSchema = z.object({
  id: idSchema,
  type: z.literal("foldout"),
  items: z.array(foldoutItemSchema).max(25),
});

export const messageElementSchema = z.discriminatedUnion("type", [
  bannerElementSchema,
  embedElementSchema,
  buttonsElementSchema,
  foldoutElementSchema,
  roleMenuElementSchema,
]);

export const builtMessageSchema = z.object({
  version: z.literal(MESSAGE_VERSION),
  themeId: z.string().min(1).max(64),
  elements: z.array(messageElementSchema).max(100),
});

export type BannerImage = z.infer<typeof bannerImageSchema>;
export type BannerElement = z.infer<typeof bannerElementSchema>;
export type EmbedField = z.infer<typeof embedFieldSchema>;
export type PictureKey = (typeof PICTURES)[number];
export type MessagePicture = z.infer<typeof messagePictureSchema>;
export type EmbedElement = z.infer<typeof embedElementSchema>;
export type MessageButton = z.infer<typeof messageButtonSchema>;
export type ButtonsElement = z.infer<typeof buttonsElementSchema>;
export type MenuRole = z.infer<typeof menuRoleSchema>;
export type RoleMenuElement = z.infer<typeof roleMenuElementSchema>;
export type FoldoutItem = z.infer<typeof foldoutItemSchema>;
export type FoldoutElement = z.infer<typeof foldoutElementSchema>;
export type MessageElement = z.infer<typeof messageElementSchema>;
export type BuiltMessage = z.infer<typeof builtMessageSchema>;

/** An element before it joins a message: presets describe these. */
export type BannerDraft = Omit<BannerElement, "id">;
export type EmbedDraft = Omit<EmbedElement, "id" | "fields"> & { fields: Omit<EmbedField, "id">[] };
type WithoutId<T> = T extends unknown ? Omit<T, "id"> : never;
export type ButtonDraft = WithoutId<MessageButton>;
export type ButtonsDraft = Omit<ButtonsElement, "id" | "buttons"> & { buttons: ButtonDraft[] };
export type MenuRoleDraft = Omit<MenuRole, "id">;
export type RoleMenuDraft = Omit<RoleMenuElement, "id" | "roles"> & { roles: MenuRoleDraft[] };
export type FoldoutItemDraft = Omit<FoldoutItem, "id">;
export type FoldoutDraft = { type: "foldout"; items: FoldoutItemDraft[] };
export type ElementDraft = BannerDraft | EmbedDraft | ButtonsDraft | FoldoutDraft | RoleMenuDraft;

/** Parses stored JSON. `null` when it isn't a message this version understands. */
export function parseBuiltMessage(value: unknown): BuiltMessage | null {
  const parsed = builtMessageSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
