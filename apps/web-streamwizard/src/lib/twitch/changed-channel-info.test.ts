import { expect, test } from "bun:test";
import { changedChannelInfo } from "./changed-channel-info";

const opened = { title: "Just hanging out", gameId: "509658" };

test("a new category leaves the title out, so a newer title on Twitch stays", () => {
  expect(changedChannelInfo(opened, { ...opened, gameId: "33214" })).toStrictEqual({ gameId: "33214" });
});

test("a new title leaves the category out", () => {
  expect(changedChannelInfo(opened, { ...opened, title: " Ranked grind " })).toStrictEqual({ title: "Ranked grind" });
});

test("a cleared title is a change, so the server can refuse it", () => {
  expect(changedChannelInfo(opened, { ...opened, title: "  " })).toStrictEqual({ title: "" });
});

test("nothing changed is nothing to send, spaces around the title included", () => {
  expect(changedChannelInfo(opened, { ...opened, title: "Just hanging out " })).toStrictEqual({});
  expect(changedChannelInfo({ title: "", gameId: undefined }, { title: "", gameId: undefined })).toStrictEqual({});
});
