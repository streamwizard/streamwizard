import { beforeEach, describe, expect, test } from "bun:test";
import { createAnsweringClient, createTestClient, type TestRow } from "../../lib/test-client";
import { countClipsByUserId, getLatestClipByUserId, getMostViewedClipByUserId } from "./clips";
import { hideGoneClips, listClipsToLookUp } from "./gone-clips";

const BEFORE = new Date("2027-03-10T12:00:00Z");
const EARLIER = "2027-03-09T12:00:00+00:00";
const LATER = "2027-03-10T12:00:01+00:00";

let clips: TestRow[];
const clip = (id: string, values: TestRow = {}): TestRow => ({
  twitch_clip_id: id,
  user_id: "ann",
  gone_from_twitch: false,
  twitch_checked_at: EARLIER,
  created_at_twitch: "2027-01-01T00:00:00+00:00",
  ...values,
});
const client = () => createTestClient({ clips });
const hidden = () => clips.filter((row) => row.gone_from_twitch).map((row) => row.twitch_clip_id);

beforeEach(() => {
  clips = [
    clip("unseen"),
    clip("hidden", { gone_from_twitch: true }),
    clip("seen", { twitch_checked_at: LATER }),
    clip("new", { created_at_twitch: "2027-03-10T11:59:00+00:00" }),
    clip("bens", { user_id: "ben" }),
  ];
});

describe("listClipsToLookUp", () => {
  const ask = { before: BEFORE, madeBefore: new Date("2027-03-10T11:45:00Z"), limit: 10 };

  test("gives the account's clips that Twitch didn't give, hidden ones too, and no new ones", async () => {
    expect(await listClipsToLookUp(client(), "ann", ask)).toEqual(["unseen", "hidden"]);
  });

  test("asks for the longest unchecked ones first, and no more than the limit", async () => {
    const { client, requests } = createAnsweringClient([{ data: [] }]);
    await listClipsToLookUp(client, "ann", ask);
    expect(requests[0]!.params).toMatchObject({ order: "twitch_checked_at.asc,id.asc", limit: "10" });
  });
});

describe("hideGoneClips", () => {
  test("hides only the account's own clips that were asked for", async () => {
    await hideGoneClips(client(), "ann", ["unseen", "bens"], BEFORE);
    expect(hidden()).toEqual(["unseen", "hidden"]);
    expect(clips[0]!.twitch_checked_at).toBe(BEFORE.toISOString());
  });

  test("leaves a clip that Twitch gave to another sync since then", async () => {
    await hideGoneClips(client(), "ann", ["seen"], BEFORE);
    expect(hidden()).toEqual(["hidden"]);
  });

  test("sends a full lookup in more than one request, so the ids fit in the address", async () => {
    const { client, requests } = createAnsweringClient([{ data: [] }, { data: [] }]);
    await hideGoneClips(client, "ann", Array.from({ length: 99 }, (_, i) => `clip-${i}`), BEFORE);
    expect(requests.map(({ params }) => params.twitch_clip_id!.split(",").length)).toEqual([50, 49]);
  });
});

test("a hidden clip isn't counted, and is never the newest or the most viewed one", async () => {
  clips = [clip("hidden", { gone_from_twitch: true }), clip("there")];
  expect(await countClipsByUserId(client(), "ann")).toBe(1);
  expect((await getLatestClipByUserId(client(), "ann")).data?.twitch_clip_id).toBe("there");
  expect((await getMostViewedClipByUserId(client(), "ann")).data?.twitch_clip_id).toBe("there");
});
