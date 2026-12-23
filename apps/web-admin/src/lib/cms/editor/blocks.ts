import { CHALLENGE_BLOCKS, CONTENT_TYPES, type ContentType } from "@repo/cms";
import { MARKDOWN } from "@/lib/cms/shortcuts";

// Everything a writer can add to a page, named the way they'd ask for it.
// One catalog, so the "+" button, the slash menu and the toolbar can never
// drift apart on what exists or what it's called.

export type BlockId =
  | "paragraph"
  | "heading"
  | "subheading"
  | "smallHeading"
  | "bulletList"
  | "orderedList"
  | "quote"
  | "note"
  | "tip"
  | "warning"
  | "codeBlock"
  | "image"
  | "embed"
  | "table"
  | "divider"
  | (typeof CHALLENGE_BLOCKS)[keyof typeof CHALLENGE_BLOCKS];

export type BlockGroup = "text" | "media" | "structure" | "challenge";

export interface BlockOption {
  id: BlockId;
  label: string;
  /** One line, in the writer's terms, about what it is for. */
  hint: string;
  group: BlockGroup;
  /** Extra words that should find it, beyond the label. */
  keywords: string[];
}

const BLOCK_GROUP_LABELS: Record<BlockGroup, string> = {
  text: "Text",
  media: "Media",
  structure: "Structure",
  challenge: "Challenge",
};

export const BLOCKS: readonly BlockOption[] = [
  { id: "paragraph", label: "Normal text", hint: "Plain paragraph", group: "text", keywords: ["paragraph", "body"] },
  { id: "heading", label: "Heading", hint: "Starts a section", group: "text", keywords: ["h2", "title", "section"] },
  { id: "subheading", label: "Subheading", hint: "Inside a section", group: "text", keywords: ["h3"] },
  { id: "smallHeading", label: "Small heading", hint: "The level below that", group: "text", keywords: ["h4"] },
  { id: "bulletList", label: "Bulleted list", hint: "Points in no order", group: "text", keywords: ["ul", "bullets"] },
  { id: "orderedList", label: "Numbered list", hint: "Steps in order", group: "text", keywords: ["ol", "steps"] },
  { id: "quote", label: "Quote", hint: "Someone else's words", group: "text", keywords: ["blockquote", "citation"] },
  { id: "note", label: "Note", hint: "Something worth knowing", group: "structure", keywords: ["callout", "info"] },
  { id: "tip", label: "Tip", hint: "A shortcut or a better way", group: "structure", keywords: ["callout", "hint"] },
  {
    id: "warning",
    label: "Warning",
    hint: "Something that can go wrong",
    group: "structure",
    keywords: ["callout", "caution", "danger"],
  },
  { id: "codeBlock", label: "Code", hint: "A command or a snippet", group: "structure", keywords: ["pre", "snippet"] },
  { id: "image", label: "Image", hint: "From the media library", group: "media", keywords: ["picture", "photo"] },
  { id: "embed", label: "Video", hint: "YouTube, Twitch clip or VOD", group: "media", keywords: ["youtube", "clip"] },
  { id: "table", label: "Table", hint: "Rows and columns", group: "structure", keywords: ["grid", "rows"] },
  { id: "divider", label: "Divider", hint: "A line between parts", group: "structure", keywords: ["hr", "rule"] },
  // Minecraft challenges only (blocksFor).
  {
    id: CHALLENGE_BLOCKS.download,
    label: "Download",
    hint: "Release, Minecraft version and store links",
    group: "challenge",
    keywords: ["release", "version", "modrinth", "hangar", "curseforge"],
  },
  {
    id: CHALLENGE_BLOCKS.quickStart,
    label: "Quick start",
    hint: "Install steps, ready to edit",
    group: "challenge",
    keywords: ["install", "setup", "steps"],
  },
  {
    id: CHALLENGE_BLOCKS.commands,
    label: "Commands",
    hint: "Typed in, or imported from the README",
    group: "challenge",
    keywords: ["readme", "command"],
  },
  {
    id: CHALLENGE_BLOCKS.settings,
    label: "Settings",
    hint: "Typed in, or imported from the README",
    group: "challenge",
    keywords: ["readme", "config"],
  },
];

/** What to type at the start of a line for a block. */
export const BLOCK_MARKDOWN: Partial<Record<BlockId, string>> = {
  heading: MARKDOWN.h2,
  subheading: MARKDOWN.h3,
  smallHeading: MARKDOWN.h4,
  bulletList: MARKDOWN.bulletList,
  orderedList: MARKDOWN.orderedList,
  quote: MARKDOWN.blockquote,
  note: MARKDOWN.note,
  tip: MARKDOWN.tip,
  warning: MARKDOWN.warning,
  codeBlock: MARKDOWN.codeBlock,
  divider: MARKDOWN.divider,
};

/** Some blocks to choose from, under the name of their group or without one. */
export interface BlockSection {
  label: string | null;
  blocks: BlockOption[];
}

const GROUP_ORDER: BlockGroup[] = ["text", "structure", "media", "challenge"];

/** The blocks under the name of their group, without the groups that have none. */
export function groupBlocks(blocks: readonly BlockOption[]): BlockSection[] {
  return GROUP_ORDER.map((group) => ({
    label: BLOCK_GROUP_LABELS[group],
    blocks: blocks.filter((block) => block.group === group),
  })).filter((section) => section.blocks.length > 0);
}

/** Blocks a page can only hold once. */
const SINGLE_BLOCKS: ReadonlySet<BlockId> = new Set([CHALLENGE_BLOCKS.download]);

/** Whether an editor's text can hold challenge blocks. No type: the text of a section. */
export function takesChallengeBlocks(type: ContentType | undefined): boolean {
  return type !== undefined && CONTENT_TYPES[type].hasChallengeBlocks;
}

/** The blocks an editor offers: challenge blocks only in a challenge's body. */
export function blocksFor(type: ContentType | undefined): BlockOption[] {
  return BLOCKS.filter((block) => block.group !== "challenge" || takesChallengeBlocks(type));
}

const CALLOUT_BLOCKS: Record<string, BlockId> = { info: "note", tip: "tip", warning: "warning" };
const HEADING_BLOCKS: Record<number, BlockId> = { 2: "heading", 3: "subheading", 4: "smallHeading" };
/** Blocks whose type in the document has another name than here. The rest is the same. */
const NODE_BLOCKS: Record<string, BlockId> = { blockquote: "quote", horizontalRule: "divider" };

/** Which block of the catalog something in the document is, or undefined when it isn't in there. */
export function blockOf(node: { type: { name: string }; attrs: Record<string, unknown> }): BlockOption | undefined {
  const type = node.type.name;
  const id =
    type === "heading"
      ? HEADING_BLOCKS[Number(node.attrs.level)]
      : type === "callout"
        ? CALLOUT_BLOCKS[String(node.attrs.variant)]
        : (NODE_BLOCKS[type] ?? type);
  return BLOCKS.find((block) => block.id === id);
}

/** Why a block can't be added right now (a single block that is already on the page), or null. */
export function blockUnavailable(id: BlockId, inDoc: (id: BlockId) => boolean): string | null {
  return SINGLE_BLOCKS.has(id) && inDoc(id) ? "Already on the page" : null;
}

/**
 * The blocks worth showing for what has been typed so far. An empty query
 * shows everything, in catalog order; otherwise label matches come before
 * keyword matches, so typing "note" doesn't bury the Note block under every
 * callout.
 */
export function matchBlocks(query: string, blocks: readonly BlockOption[] = BLOCKS): BlockOption[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...blocks];

  const byLabel: BlockOption[] = [];
  const byKeyword: BlockOption[] = [];
  for (const block of blocks) {
    if (block.label.toLowerCase().includes(needle)) byLabel.push(block);
    else if (block.keywords.some((word) => word.includes(needle)) || block.hint.toLowerCase().includes(needle)) {
      byKeyword.push(block);
    }
  }
  return [...byLabel, ...byKeyword];
}
