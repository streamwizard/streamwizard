import { Node } from "@tiptap/core";
import type { Node as PmNode } from "@tiptap/pm/model";
import {
  CHALLENGE_BLOCKS,
  EMPTY_CHALLENGE_DOWNLOAD,
  cleanChallengeCommandsAttrs,
  cleanChallengeDownloadAttrs,
  cleanChallengeQuickStartAttrs,
  cleanChallengeSettingsAttrs,
  defaultQuickStartSteps,
  type ChallengeBlockType,
  type ChallengeDownloadAttrs,
  type ChallengeLoader,
  type DocNode,
} from "@repo/cms";

// The editor schema of the Minecraft challenge blocks (@repo/cms
// challenge-blocks.ts), without their React views: atoms whose data lives in
// attrs, exactly the shape sanitizeDoc keeps. The editor's HTML is never
// stored; it only carries a block through copy and paste inside the editor,
// as one JSON data attribute.

const ATTRS = "data-attrs";

type Clean = (attrs: Record<string, unknown>) => object;

const BLOCKS: Record<ChallengeBlockType, { defaults: Record<string, unknown>; clean: Clean }> = {
  [CHALLENGE_BLOCKS.download]: { defaults: { ...EMPTY_CHALLENGE_DOWNLOAD }, clean: cleanChallengeDownloadAttrs },
  [CHALLENGE_BLOCKS.quickStart]: { defaults: { steps: [] }, clean: cleanChallengeQuickStartAttrs },
  [CHALLENGE_BLOCKS.commands]: { defaults: { commands: [] }, clean: cleanChallengeCommandsAttrs },
  [CHALLENGE_BLOCKS.settings]: { defaults: { settings: [] }, clean: cleanChallengeSettingsAttrs },
};

function readAttrs(element: HTMLElement): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(element.getAttribute(ATTRS) ?? "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function challengeNode(name: ChallengeBlockType) {
  const { defaults, clean } = BLOCKS[name];
  return Node.create({
    name,
    group: "block",
    atom: true,
    draggable: true,
    selectable: true,
    addAttributes() {
      return Object.fromEntries(
        Object.entries(defaults).map(([key, value]) => [
          key,
          {
            default: value,
            rendered: false,
            parseHTML: (element: HTMLElement) => (clean(readAttrs(element)) as Record<string, unknown>)[key],
          },
        ]),
      );
    },
    parseHTML() {
      return [{ tag: `div[data-type="${name}"]` }];
    },
    renderHTML({ node }) {
      return ["div", { "data-type": name, [ATTRS]: JSON.stringify(node.attrs) }];
    },
  });
}

export const ChallengeDownloadNode = challengeNode(CHALLENGE_BLOCKS.download);
export const ChallengeQuickStartNode = challengeNode(CHALLENGE_BLOCKS.quickStart);
export const ChallengeCommandsNode = challengeNode(CHALLENGE_BLOCKS.commands);
export const ChallengeSettingsNode = challengeNode(CHALLENGE_BLOCKS.settings);

export const CHALLENGE_BLOCK_TYPES = Object.values(CHALLENGE_BLOCKS) as ChallengeBlockType[];

export function isChallengeBlockType(value: string): value is ChallengeBlockType {
  return (CHALLENGE_BLOCK_TYPES as string[]).includes(value);
}

/**
 * A new block of a type: what the insert menu, the slash menu and the template
 * put in. Empty, except a quick start block, which starts with the default
 * steps for the loader (the download block's, when the document has one).
 */
export function challengeBlockNode(type: ChallengeBlockType, loader: ChallengeLoader = "paper"): DocNode {
  if (type === CHALLENGE_BLOCKS.quickStart) return { type, attrs: { steps: defaultQuickStartSteps(loader) } };
  return { type, attrs: structuredClone(BLOCKS[type].defaults) };
}

/** The first node of a type anywhere in an editor document. */
export function findNodeOfType(doc: PmNode, type: string): PmNode | null {
  let found: PmNode | null = null;
  doc.descendants((node) => {
    if (found) return false;
    if (node.type.name === type) found = node;
    return !found;
  });
  return found;
}

/** The download block's data in an editor document, or null when it has none. */
export function downloadAttrsIn(doc: PmNode): ChallengeDownloadAttrs | null {
  const node = findNodeOfType(doc, CHALLENGE_BLOCKS.download);
  return node ? cleanChallengeDownloadAttrs(node.attrs) : null;
}
