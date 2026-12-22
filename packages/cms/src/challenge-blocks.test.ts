import { describe, expect, it } from "bun:test";
import { CHALLENGE_BLOCKS, challengeFromDoc, defaultQuickStartSteps, hasChallengeBlock } from "./challenge-blocks";
import { sanitizeDoc } from "./doc";

const download = {
  type: CHALLENGE_BLOCKS.download,
  attrs: {
    releaseSlug: "random-letter-blocks",
    loader: "paper",
    minecraftVersion: "26.4.1",
    links: { hangar: "https://hangar.papermc.io/streamwizard/RandomLetterBlocks", modrinth: "https://evil.example/x" },
  },
};
const commands = {
  type: CHALLENGE_BLOCKS.commands,
  attrs: { commands: [{ command: "/challenge start", description: "Start the challenge" }, { command: "nope" }] },
};
const settings = {
  type: CHALLENGE_BLOCKS.settings,
  attrs: {
    settings: [
      { category: "round", name: "play-seconds", default: "60", description: "Free play", config_key: "play-seconds" },
    ],
  },
};
const doc = (...content: unknown[]) => ({ type: "doc", content });

describe("challenge blocks in sanitizeDoc", () => {
  it("keeps the blocks and cleans their attrs", () => {
    const { doc: clean } = sanitizeDoc(
      doc(download, { type: CHALLENGE_BLOCKS.quickStart, attrs: { x: 1 } }, commands, settings),
    );
    expect(clean.content).toEqual([
      {
        type: CHALLENGE_BLOCKS.download,
        attrs: {
          releaseSlug: "random-letter-blocks",
          loader: "paper",
          minecraftVersion: "26.4.1",
          links: { hangar: "https://hangar.papermc.io/streamwizard/RandomLetterBlocks" },
        },
      },
      { type: CHALLENGE_BLOCKS.quickStart, attrs: { steps: [] } },
      {
        type: CHALLENGE_BLOCKS.commands,
        attrs: { commands: [{ command: "/challenge start", description: "Start the challenge" }] },
      },
      settings,
    ]);
  });

  it("keeps a half-filled download block as a draft", () => {
    const { doc: clean } = sanitizeDoc(
      doc({ type: CHALLENGE_BLOCKS.download, attrs: { releaseSlug: "Bad Slug", loader: "forge" } }),
    );
    expect(clean.content?.[0]?.attrs).toEqual({ releaseSlug: "", loader: "paper", minecraftVersion: "", links: {} });
  });
});

describe("quick start steps", () => {
  it("keeps up to 6 steps and drops empty ones", () => {
    const steps = Array.from({ length: 8 }, (_, i) => ({ title: `Step ${i}`, body: "  some   text " }));
    const { doc: clean } = sanitizeDoc(
      doc({ type: CHALLENGE_BLOCKS.quickStart, attrs: { steps: [{ title: "", body: "" }, ...steps] } }),
    );
    const kept = clean.content?.[0]?.attrs?.steps as { title: string; body: string }[];
    expect(kept).toHaveLength(6);
    expect(kept[0]).toEqual({ title: "Step 0", body: "some text" });
  });

  it("has defaults per loader", () => {
    expect(defaultQuickStartSteps("paper").map((s) => s.title)).toEqual([
      "Download the jar",
      "Drop it in `plugins`",
      "Type `/challenge start`",
    ]);
    expect(defaultQuickStartSteps("fabric")[1]?.body).toContain("{version}");
  });
});

describe("challengeFromDoc", () => {
  it("reads the download, commands and settings blocks", () => {
    const fields = challengeFromDoc(doc({ type: "paragraph" }, download, commands, settings));
    expect(fields.release_slug).toBe("random-letter-blocks");
    expect(fields.loader).toBe("paper");
    expect(fields.minecraft_version).toBe("26.4.1");
    expect(fields.links).toEqual({ hangar: "https://hangar.papermc.io/streamwizard/RandomLetterBlocks" });
    expect(fields.commands).toHaveLength(1);
    expect(fields.settings).toHaveLength(1);
  });

  it("is empty without blocks", () => {
    expect(challengeFromDoc(doc({ type: "paragraph" }))).toMatchObject({
      release_slug: "",
      commands: [],
      settings: [],
    });
    expect(challengeFromDoc(null).release_slug).toBe("");
  });

  it("finds blocks nested in other blocks", () => {
    expect(hasChallengeBlock(doc({ type: "callout", content: [download] }), CHALLENGE_BLOCKS.download)).toBe(true);
    expect(hasChallengeBlock(doc(), CHALLENGE_BLOCKS.commands)).toBe(false);
  });
});
