import { describe, expect, test } from "bun:test";
import { feedStatus, type IngestFeed, ingestFeedOf, isFeedSourceKind, putFeedBack } from "./ingest-feed";
import { obsPullUrl } from "./obs-irl";

const HOST = "100.64.0.5";
const KEYS = [{ id: "3f1c1d7e-1f0e-4f0a-9d55-0c8f3f1d2a10", output_key: "abc123" }];

// What each kind of source has in OBS while it shows the user's feed.
const SOURCES = [
  { kind: "ffmpeg_source", settings: { input: obsPullUrl(HOST, "abc123"), is_local_file: false }, add: "media" },
  { kind: "streamwizard_source", settings: { feed_id: KEYS[0]!.id }, add: "plugin" },
] as const;

describe.each([...SOURCES])("a $kind", ({ kind, settings, add }) => {
  const setting = Object.keys(settings)[0]!;
  const feed = ingestFeedOf(kind, settings);
  const status = (value: unknown) => feedStatus(ingestFeedOf(kind, { [setting]: value }), HOST, KEYS);

  test("that shows the user's feed is watched", () => {
    expect(isFeedSourceKind(kind)).toBe(true);
    expect(feedStatus(feed, HOST, KEYS)).toBe("mine");
  });

  test("with a key we haven't seen is told apart from one without a feed", () => {
    expect(feedStatus(feed, HOST, [])).toBe("unknown");
    expect(status("")).toBe("none");
    expect(status(undefined)).toBe("none");
  });

  test("goes back into the scene it was taken out of, with its feed", async () => {
    const obs = fakeObs();
    await putFeedBack(obs, { kind: "removed", sceneName: "IRL", sourceName: "Cam" }, feed);
    expect(obs.calls).toEqual([[add, "IRL", "Cam", feed.value]]);
  });

  test("that still exists in another scene goes back as that source", async () => {
    const obs = fakeObs({ nameTaken: true });
    await putFeedBack(obs, { kind: "removed", sceneName: "IRL", sourceName: "Cam" }, feed);
    expect(obs.calls.at(-1)).toEqual(["existing", "IRL", "Cam"]);
  });

  test("that lost its feed gets it back in place", async () => {
    const obs = fakeObs();
    await putFeedBack(obs, { kind: "broken", sourceName: "Cam" }, feed);
    expect(obs.calls).toEqual([["settings", "Cam", { [setting]: feed.value }]]);
  });
});

test("the id of an output key is no stream id, and its key is no feed id", () => {
  const swapped: IngestFeed[] = [
    { inputKind: "ffmpeg_source", value: obsPullUrl(HOST, KEYS[0]!.id) },
    { inputKind: "streamwizard_source", value: "abc123" },
  ];
  expect(swapped.map((feed) => feedStatus(feed, HOST, KEYS))).toEqual(["unknown", "unknown"]);
});

test("other sources, nested scenes and groups are left alone", () => {
  for (const kind of ["browser_source", "constructor", null, undefined]) expect(isFeedSourceKind(kind)).toBe(false);
});

function fakeObs({ nameTaken = false } = {}) {
  const calls: unknown[][] = [];
  const add = (name: string) => async (...args: unknown[]) => {
    calls.push([name, ...args]);
    if (nameTaken) throw new Error("A source already exists by that name");
  };
  return {
    calls,
    addMediaSourceToScene: add("media"),
    addStreamwizardSourceToScene: add("plugin"),
    addExistingSourceToScene: async (...args: unknown[]) => void calls.push(["existing", ...args]),
    setInputSettings: async (...args: unknown[]) => void calls.push(["settings", ...args]),
  };
}
