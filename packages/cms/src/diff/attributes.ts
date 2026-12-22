// What the comparison calls every block, mark and attribute a stored body can
// have. An attribute that isn't here still shows up as "Something else changed
// here"; schema.test.ts fails until it gets a name, so that stays the
// exception for documents a newer deploy wrote.

import { CALLOUT_VARIANTS, IMAGE_ALIGNS } from "../doc";

export interface AttributeName {
  label: string;
  /** What a missing value means, so writing the default down isn't a change. */
  default?: unknown;
  /** Names for fixed choices. */
  values?: Record<string, string>;
  /** Written text, compared word by word. The rest is shown whole. */
  prose?: boolean;
  /** Said another way (a heading's level in its name, an image by its picture). */
  implied?: boolean;
}

interface BlockTypeName {
  label: string;
  attrs?: Record<string, AttributeName>;
}

const CELL: Record<string, AttributeName> = {
  colspan: { label: "Columns wide", default: 1 },
  rowspan: { label: "Rows high", default: 1 },
};

/** By node type. The last three are the rows of a challenge block, compared as blocks of their own. */
export const BLOCK_NAMES: Record<string, BlockTypeName> = {
  paragraph: { label: "Paragraph" },
  heading: { label: "Heading", attrs: { level: { label: "Level", implied: true }, anchor: { label: "Link to this heading" } } },
  bulletList: { label: "Bullet list" },
  orderedList: { label: "Numbered list", attrs: { start: { label: "Numbering starts at", default: 1 } } },
  listItem: { label: "List item" },
  blockquote: { label: "Quote" },
  codeBlock: { label: "Code block", attrs: { language: { label: "Code language" } } },
  horizontalRule: { label: "Divider" },
  image: {
    label: "Image",
    attrs: {
      assetId: { label: "Picture", implied: true },
      alt: { label: "Alt text", prose: true },
      decorative: { label: "Decorative", default: false },
      caption: { label: "Caption", prose: true },
      src: { label: "Image address" },
      width: { label: "Original width" },
      height: { label: "Original height" },
      size: { label: "Size (% of the text)", default: 100 },
      align: {
        label: "Position",
        default: "center",
        values: { left: "Left", right: "Right", center: "Centre" } satisfies Record<(typeof IMAGE_ALIGNS)[number], string> &
          Record<string, string>,
      },
    },
  },
  callout: {
    label: "Callout",
    attrs: {
      variant: {
        label: "Callout type",
        values: { info: "Info", tip: "Tip", warning: "Warning" } satisfies Record<(typeof CALLOUT_VARIANTS)[number], string>,
      },
    },
  },
  embed: {
    label: "Video",
    attrs: {
      provider: {
        label: "Video site",
        values: { youtube: "YouTube", twitch_clip: "Twitch clip", twitch_video: "Twitch video" },
      },
      id: { label: "Video" },
    },
  },
  table: { label: "Table" },
  tableRow: { label: "Table row" },
  tableHeader: { label: "Header cell", attrs: CELL },
  tableCell: { label: "Cell", attrs: CELL },
  challengeDownload: {
    label: "Download box",
    attrs: {
      releaseSlug: { label: "Release name" },
      loader: { label: "Runs on", values: { paper: "Paper", fabric: "Fabric" } },
      minecraftVersion: { label: "Minecraft version" },
      "links.modrinth": { label: "Modrinth link" },
      "links.hangar": { label: "Hangar link" },
      "links.curseforge": { label: "CurseForge link" },
    },
  },
  challengeQuickStart: { label: "Quick start" },
  challengeCommands: { label: "Commands" },
  challengeSettings: { label: "Settings" },
  challengeStep: { label: "Step", attrs: { title: { label: "Title", prose: true }, body: { label: "Text", prose: true } } },
  challengeCommand: {
    label: "Command",
    attrs: { command: { label: "Command" }, description: { label: "Description", prose: true } },
  },
  challengeSetting: {
    label: "Setting",
    attrs: {
      category: { label: "Category" },
      name: { label: "Name" },
      default: { label: "Default" },
      description: { label: "Description", prose: true },
      config_key: { label: "Config key" },
    },
  },
};

/** Attributes that hold a list of rows, and what one row is called. */
export const ROW_ATTRIBUTES: Record<string, Record<string, string>> = {
  challengeQuickStart: { steps: "challengeStep" },
  challengeCommands: { commands: "challengeCommand" },
  challengeSettings: { settings: "challengeSetting" },
};

export const LINE_BREAK = "hardBreak";

/** By mark type. A line break sits in the text as a character with its own mark. */
export const MARK_NAMES: Record<string, string> = {
  bold: "Bold",
  italic: "Italic",
  strike: "Strikethrough",
  code: "Code",
  link: "Link",
  [LINE_BREAK]: "Line break",
};

export function attributeName(type: string, name: string): AttributeName | undefined {
  const attrs = BLOCK_NAMES[type]?.attrs;
  return attrs && Object.hasOwn(attrs, name) ? attrs[name] : undefined;
}
