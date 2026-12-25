import { describe, expect, test } from "bun:test";
import { addIrlSource } from "./add-irl-source";
import { obsPullUrl } from "./obs-irl";

const FEED = {
  obsPullHost: "100.64.0.5",
  outputKey: { id: "3f1c1d7e-1f0e-4f0a-9d55-0c8f3f1d2a10", output_key: "abc123" },
  stillWanted: () => true,
  pluginSources: true,
};

function fakeObs(hasPlugin: () => Promise<boolean>) {
  const added: unknown[][] = [];
  return {
    added,
    hasStreamwizardSource: hasPlugin,
    addStreamwizardSourceToScene: async (...args: unknown[]) => void added.push(["plugin", ...args]),
    addMediaSourceToScene: async (...args: unknown[]) => void added.push(["srt", ...args]),
  };
}

const SRT = ["srt", "IRL", "StreamWizard Ingest", obsPullUrl(FEED.obsPullHost, FEED.outputKey.output_key)];

describe("addIrlSource", () => {
  test("OBS with the plugin gets its source, with the id of the output key and not the key", async () => {
    const obs = fakeObs(async () => true);
    expect(await addIrlSource(obs, FEED)).toBe(true);
    expect(obs.added).toEqual([["plugin", "IRL", "StreamWizard Ingest", FEED.outputKey.id]]);
  });

  test("OBS without the plugin gets the SRT source", async () => {
    const obs = fakeObs(async () => false);
    expect(await addIrlSource(obs, FEED)).toBe(true);
    expect(obs.added).toEqual([SRT]);
  });

  test("so does one that doesn't answer the question", async () => {
    const obs = fakeObs(async () => {
      throw new Error("Request timed out");
    });
    await addIrlSource(obs, FEED);
    expect(obs.added).toEqual([SRT]);
  });

  test("and every OBS while plugin sources are off", async () => {
    const obs = fakeObs(async () => true);
    await addIrlSource(obs, { ...FEED, pluginSources: false });
    expect(obs.added).toEqual([SRT]);
  });

  test("adds nothing when a newer run took over while OBS answered", async () => {
    const obs = fakeObs(async () => true);
    expect(await addIrlSource(obs, { ...FEED, stillWanted: () => false })).toBe(false);
    expect(obs.added).toEqual([]);
  });
});
