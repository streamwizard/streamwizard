import { describe, expect, test } from "bun:test";
import type { TwitchVideo } from "@/types/twitch-video";
import { nextPage, previousPage, type VodsPage } from "./vods-paging";

const vods = (...ids: string[]) => ids.map((id) => ({ id }) as TwitchVideo);

const first: VodsPage = { videos: vods("1", "2"), cursor: "to-2", cursorHistory: [] };
const second: VodsPage = { videos: vods("3", "4"), cursor: "to-3", cursorHistory: ["to-2"] };

describe("nextPage", () => {
  test("opens a page with videos and remembers how it got there", () => {
    expect(nextPage(first, "to-2", { videos: vods("3", "4"), cursor: "to-3" })).toEqual(second);
  });

  test("stays on the page when the next one is empty, and switches Next off, also when a cursor came with it", () => {
    for (const cursor of ["to-4", undefined]) {
      expect(nextPage(second, "to-3", { videos: [], cursor })).toEqual({ ...second, cursor: undefined });
    }
  });
});

describe("previousPage", () => {
  test("still goes back after an empty next page", () => {
    const stayed = nextPage(second, "to-3", { videos: [], cursor: "to-4" });
    expect(previousPage(stayed, { videos: first.videos, cursor: "to-2" })).toEqual(first);
  });

  test("never opens an empty page while there is one before it", () => {
    const third: VodsPage = { videos: vods("5"), cursor: undefined, cursorHistory: ["to-2", "to-3"] };
    expect(previousPage(third, { videos: [], cursor: "to-3" })).toEqual({ ...third, cursorHistory: ["to-2"] });
  });

  test("an empty first page means the channel has no videos left", () => {
    expect(previousPage(second, { videos: [] })).toEqual({ videos: [], cursor: undefined, cursorHistory: [] });
  });
});
