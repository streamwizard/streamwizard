import { describe, expect, it } from "bun:test";
import { getSchema } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { CHALLENGE_BLOCKS, EMPTY_CHALLENGE_DOWNLOAD, defaultQuickStartSteps, sanitizeDoc, type DocNode } from "@repo/cms";
import {
  CHALLENGE_BLOCK_TYPES,
  ChallengeCommandsNode,
  ChallengeDownloadNode,
  ChallengeQuickStartNode,
  ChallengeSettingsNode,
  challengeBlockNode,
  downloadAttrsIn,
  findNodeOfType,
  isChallengeBlockType,
} from "./challenge-nodes";

const schema = getSchema([
  StarterKit,
  ChallengeDownloadNode,
  ChallengeQuickStartNode,
  ChallengeCommandsNode,
  ChallengeSettingsNode,
]);

const download: DocNode = {
  type: CHALLENGE_BLOCKS.download,
  attrs: {
    releaseSlug: "random-letter-blocks",
    loader: "fabric",
    minecraftVersion: "26.4.1",
    links: { hangar: "https://hangar.papermc.io/streamwizard/RandomLetterBlocks" },
  },
};
const commands: DocNode = {
  type: CHALLENGE_BLOCKS.commands,
  attrs: { commands: [{ command: "/challenge start", description: "Starts a round, `now`." }] },
};
const settings: DocNode = {
  type: CHALLENGE_BLOCKS.settings,
  attrs: {
    settings: [{ category: "round", name: "play-seconds", default: "60", description: "", config_key: "round.play" }],
  },
};
const quickStart: DocNode = {
  type: CHALLENGE_BLOCKS.quickStart,
  attrs: { steps: [{ title: "Drop it in `plugins`", body: "For Minecraft {version}." }] },
};
const paragraph: DocNode = { type: "paragraph", content: [{ type: "text", text: "Intro" }] };

/** A body through the editor schema and back, as the editor hands it to onChange. */
function throughEditor(content: DocNode[]) {
  return schema.nodeFromJSON({ type: "doc", content }).toJSON() as { content: DocNode[] };
}

describe("challenge nodes", () => {
  it("round-trip the sanitized attrs exactly through the editor schema", () => {
    const clean = sanitizeDoc({ type: "doc", content: [download, paragraph, quickStart, commands, settings] }).doc;
    const edited = throughEditor(clean.content);
    expect(edited.content).toEqual(clean.content);
    const again = sanitizeDoc({ type: "doc", content: edited.content });
    expect(again.issues).toEqual([]);
    expect(again.doc).toEqual(clean);
  });

  it("fill in defaults for a block without attrs", () => {
    const edited = throughEditor([
      { type: CHALLENGE_BLOCKS.download },
      { type: CHALLENGE_BLOCKS.quickStart },
      { type: CHALLENGE_BLOCKS.commands },
    ]);
    expect(edited.content).toEqual([
      { type: CHALLENGE_BLOCKS.download, attrs: EMPTY_CHALLENGE_DOWNLOAD },
      { type: CHALLENGE_BLOCKS.quickStart, attrs: { steps: [] } },
      { type: CHALLENGE_BLOCKS.commands, attrs: { commands: [] } },
    ] as DocNode[]);
  });

  it("insert a quick start block with the default steps for the loader", () => {
    expect(challengeBlockNode(CHALLENGE_BLOCKS.quickStart).attrs).toEqual({ steps: defaultQuickStartSteps("paper") });
    expect(challengeBlockNode(CHALLENGE_BLOCKS.quickStart, "fabric").attrs).toEqual({
      steps: defaultQuickStartSteps("fabric"),
    });
    // The loader only matters to the quick start block.
    expect(challengeBlockNode(CHALLENGE_BLOCKS.commands, "fabric").attrs).toEqual({ commands: [] });
  });

  it("insert as new blocks that sanitize to themselves", () => {
    const nodes = CHALLENGE_BLOCK_TYPES.map((type) => challengeBlockNode(type));
    expect(nodes.map((node) => node.type)).toEqual(CHALLENGE_BLOCK_TYPES);
    for (const node of [
      ...nodes,
      challengeBlockNode(CHALLENGE_BLOCKS.quickStart, "fabric"),
    ]) {
      const { doc, issues } = sanitizeDoc({ type: "doc", content: [node] });
      expect(issues).toEqual([]);
      expect(doc.content[0]?.attrs ?? {}).toEqual(node.attrs ?? {});
    }
    // A fresh copy each time: editing one block never touches another's defaults.
    expect(challengeBlockNode(CHALLENGE_BLOCKS.download).attrs).not.toBe(challengeBlockNode(CHALLENGE_BLOCKS.download).attrs);
  });

  it("find the download block's data in an editor document", () => {
    const doc = schema.nodeFromJSON({ type: "doc", content: [paragraph, download] });
    expect(downloadAttrsIn(doc)).toEqual(download.attrs as never);
    expect(findNodeOfType(doc, CHALLENGE_BLOCKS.settings)).toBeNull();
    expect(downloadAttrsIn(schema.nodeFromJSON({ type: "doc", content: [paragraph] }))).toBeNull();
  });

  it("know their own type names", () => {
    expect(isChallengeBlockType(CHALLENGE_BLOCKS.settings)).toBe(true);
    expect(isChallengeBlockType("image")).toBe(false);
  });
});
