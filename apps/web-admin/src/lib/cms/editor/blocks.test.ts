import { describe, expect, it } from "bun:test";
import { getSchema } from "@tiptap/core";
import { CHALLENGE_BLOCKS } from "@repo/cms";
import { cmsExtensions } from "@/components/content/editor/blocks/extensions";
import { BLOCKS, blockOf, blockUnavailable, blocksFor, matchBlocks } from "@/lib/cms/editor/blocks";

describe("BLOCKS", () => {
  it("names everything in the writer's words", () => {
    // No schema vocabulary on screen: "h2" and "hr" are search terms, not labels.
    for (const block of BLOCKS) expect(block.label).not.toMatch(/^h[1-6]$|node|hr$/i);
  });

  it("has unique ids", () => {
    const ids = BLOCKS.map((block) => block.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("blockOf", () => {
  const name = (type: string, attrs = {}) => blockOf({ type: { name: type }, attrs })?.label;

  it("finds the writer's word for what is in the document", () => {
    expect(name("paragraph")).toBe("Normal text");
    expect(name("heading", { level: 2 })).toBe("Heading");
    expect(name("callout", { variant: "tip" })).toBe("Tip");
    expect(name("blockquote")).toBe("Quote");
  });

  it("knows every block that can be at the top of a page", () => {
    const schema = getSchema(cmsExtensions(""));
    const top = Object.values(schema.nodes).filter((type) => type.isInGroup("block"));
    const nameless = top.filter((type) => !["heading", "callout"].includes(type.name) && !name(type.name));
    expect(nameless.map((type) => type.name)).toEqual([]);
  });
});

describe("matchBlocks", () => {
  it("shows everything for an empty query", () => {
    expect(matchBlocks("")).toHaveLength(BLOCKS.length);
    expect(matchBlocks("   ")).toHaveLength(BLOCKS.length);
  });

  it("finds a block by the name on screen", () => {
    expect(matchBlocks("warn")[0]?.id).toBe("warning");
  });

  it("finds a block by what someone used to call it", () => {
    expect(matchBlocks("h3")[0]?.id).toBe("subheading");
    expect(matchBlocks("youtube")[0]?.id).toBe("embed");
  });

  it("puts a label match before a keyword match", () => {
    // "Note" is a block; it is also a keyword on nothing else that outranks it.
    expect(matchBlocks("note")[0]?.id).toBe("note");
  });

  it("ignores case", () => {
    expect(matchBlocks("TABLE")[0]?.id).toBe("table");
  });

  it("returns nothing when nothing matches", () => {
    expect(matchBlocks("zzzz")).toEqual([]);
  });
});

describe("blocksFor", () => {
  const challengeIds = Object.values(CHALLENGE_BLOCKS) as string[];

  it("offers the challenge blocks only in a challenge", () => {
    expect(blocksFor("challenge").filter((block) => block.group === "challenge").map((block) => block.id)).toEqual([
      CHALLENGE_BLOCKS.download,
      CHALLENGE_BLOCKS.quickStart,
      CHALLENGE_BLOCKS.commands,
      CHALLENGE_BLOCKS.settings,
    ]);
    for (const type of ["blog", "guide", undefined] as const) {
      expect(blocksFor(type).some((block) => challengeIds.includes(block.id))).toBe(false);
    }
  });

  it("keeps everything else for every type", () => {
    expect(blocksFor("blog")).toHaveLength(BLOCKS.length - challengeIds.length);
    expect(blocksFor("challenge")).toHaveLength(BLOCKS.length);
  });
});

describe("blockUnavailable", () => {
  it("allows one download block per page", () => {
    expect(blockUnavailable(CHALLENGE_BLOCKS.download, () => false)).toBeNull();
    expect(blockUnavailable(CHALLENGE_BLOCKS.download, (id) => id === CHALLENGE_BLOCKS.download)).toBe(
      "Already on the page",
    );
    expect(blockUnavailable(CHALLENGE_BLOCKS.commands, () => true)).toBeNull();
  });
});
