// The Minecraft challenge blocks of a body: Tiptap nodes an admin inserts
// where they want them, like an image or a callout. They are atoms (no
// children); everything they show lives in their attrs, cleaned here by
// sanitizeDoc like any other node.
//
//   challengeDownload    the challenge's release and platform data. The
//                        public page shows it as the download box at the
//                        top, so the block itself draws nothing in the body.
//   challengeQuickStart  the install steps, written in the block (defaults
//                        per loader from defaultQuickStartSteps).
//   challengeCommands    the commands, imported from the README.
//   challengeSettings    the settings reference, imported from the README.
//
// cms_content.challenge is derived from these on every save
// (challengeFromDoc), so list cards and the download box can read one column
// without parsing the body.

import {
  CHALLENGE_LINK_HOSTS,
  type ChallengeCommand,
  type ChallengeFields,
  type ChallengeLinkKind,
  type ChallengeLoader,
  type ChallengeSetting,
  EMPTY_CHALLENGE_FIELDS,
  isChallengeLink,
  isChallengeLoader,
  isValidMinecraftVersion,
  parseChallengeCommands,
  parseChallengeSettings,
} from "./challenge";
import { isValidSlug } from "./slug";

export const CHALLENGE_BLOCKS = {
  download: "challengeDownload",
  quickStart: "challengeQuickStart",
  commands: "challengeCommands",
  settings: "challengeSettings",
} as const;
export type ChallengeBlockType = (typeof CHALLENGE_BLOCKS)[keyof typeof CHALLENGE_BLOCKS];

/** attrs of a challengeDownload node. Strings are "" when not filled in yet. */
export interface ChallengeDownloadAttrs {
  releaseSlug: string;
  loader: ChallengeLoader;
  minecraftVersion: string;
  links: Partial<Record<ChallengeLinkKind, string>>;
}

export const EMPTY_CHALLENGE_DOWNLOAD: ChallengeDownloadAttrs = {
  releaseSlug: "",
  loader: "paper",
  minecraftVersion: "",
  links: {},
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Cleans challengeDownload attrs. Half-filled values stay (the editor is a draft); invalid ones become "". */
export function cleanChallengeDownloadAttrs(attrs: Record<string, unknown>): ChallengeDownloadAttrs {
  const links: ChallengeDownloadAttrs["links"] = {};
  if (isRecord(attrs.links)) {
    for (const kind of Object.keys(CHALLENGE_LINK_HOSTS) as ChallengeLinkKind[]) {
      const link = attrs.links[kind];
      if (typeof link === "string" && isChallengeLink(kind, link.trim())) links[kind] = link.trim();
    }
  }
  const releaseSlug = typeof attrs.releaseSlug === "string" ? attrs.releaseSlug.trim() : "";
  const minecraftVersion = typeof attrs.minecraftVersion === "string" ? attrs.minecraftVersion.trim() : "";
  return {
    releaseSlug: isValidSlug(releaseSlug) ? releaseSlug : "",
    loader: isChallengeLoader(attrs.loader) ? attrs.loader : "paper",
    minecraftVersion: isValidMinecraftVersion(minecraftVersion) ? minecraftVersion : "",
    links,
  };
}

/** One quick start step. Text may hold `code`, [links](https://...) and {version}. */
export interface ChallengeStep {
  title: string;
  body: string;
}

export const MAX_QUICK_START_STEPS = 6;
export const MAX_STEP_TITLE_LENGTH = 120;
export const MAX_STEP_BODY_LENGTH = 400;

/**
 * The steps a new quick start block starts with. Plain text in the inline
 * syntax (inline-text.ts), so the admin can change every word. "#download" is
 * the download box at the top of a challenge page.
 */
export function defaultQuickStartSteps(loader: ChallengeLoader): ChallengeStep[] {
  const download = { title: "Download the jar", body: "From the [download box](#download) at the top of the page." };
  if (loader === "fabric") {
    return [
      download,
      {
        title: "Drop it in `mods`",
        body: "Next to [Fabric API](https://modrinth.com/mod/fabric-api), on Fabric Loader for Minecraft {version}.",
      },
      { title: "Play", body: "Start the game or server. Playing together? The server needs both jars too." },
    ];
  }
  return [
    download,
    { title: "Drop it in `plugins`", body: "On a Paper or Purpur server for Minecraft {version}. Restart." },
    { title: "Type `/challenge start`", body: "As an op. Everyone joins with normal Minecraft." },
  ];
}

function cleanLine(value: unknown, max: number): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";
}

/** Cleans challengeQuickStart attrs: up to 6 steps, each with a title or a body. */
export function cleanChallengeQuickStartAttrs(attrs: Record<string, unknown>): { steps: ChallengeStep[] } {
  if (!Array.isArray(attrs.steps)) return { steps: [] };
  const steps: ChallengeStep[] = [];
  for (const item of attrs.steps) {
    if (!isRecord(item)) continue;
    const step = {
      title: cleanLine(item.title, MAX_STEP_TITLE_LENGTH),
      body: cleanLine(item.body, MAX_STEP_BODY_LENGTH),
    };
    if (step.title || step.body) steps.push(step);
  }
  return { steps: steps.slice(0, MAX_QUICK_START_STEPS) };
}

export function cleanChallengeCommandsAttrs(attrs: Record<string, unknown>): { commands: ChallengeCommand[] } {
  return { commands: parseChallengeCommands(attrs.commands) };
}

export function cleanChallengeSettingsAttrs(attrs: Record<string, unknown>): { settings: ChallengeSetting[] } {
  return { settings: parseChallengeSettings(attrs.settings) };
}

interface DocLike {
  type?: unknown;
  attrs?: unknown;
  content?: unknown;
}

/** The first top-level node of a type, depth-first through the whole document. */
function findNode(node: DocLike, type: string): DocLike | null {
  if (node.type === type) return node;
  if (!Array.isArray(node.content)) return null;
  for (const child of node.content) {
    if (!isRecord(child)) continue;
    const found = findNode(child, type);
    if (found) return found;
  }
  return null;
}

function attrsOf(node: DocLike | null): Record<string, unknown> {
  return node && isRecord(node.attrs) ? node.attrs : {};
}

/** Whether the body has a block of this type. */
export function hasChallengeBlock(doc: unknown, type: ChallengeBlockType): boolean {
  return isRecord(doc) && findNode(doc, type) !== null;
}

/**
 * The challenge fields a body describes: the download block's data and the
 * first commands and settings blocks. With no download block the fields are
 * empty (and the publish checks say so). What cms_content.challenge stores.
 */
export function challengeFromDoc(doc: unknown): ChallengeFields {
  if (!isRecord(doc)) return { ...EMPTY_CHALLENGE_FIELDS };
  const download = cleanChallengeDownloadAttrs(attrsOf(findNode(doc, CHALLENGE_BLOCKS.download)));
  return {
    ...EMPTY_CHALLENGE_FIELDS,
    release_slug: download.releaseSlug,
    loader: download.loader,
    minecraft_version: download.minecraftVersion,
    links: download.links,
    commands: cleanChallengeCommandsAttrs(attrsOf(findNode(doc, CHALLENGE_BLOCKS.commands))).commands,
    settings: cleanChallengeSettingsAttrs(attrsOf(findNode(doc, CHALLENGE_BLOCKS.settings))).settings,
  };
}
