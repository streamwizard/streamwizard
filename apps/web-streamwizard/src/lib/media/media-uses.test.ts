import { expect, test } from "bun:test";
import type { MediaUse, UserAsset } from "@/types/media";
import { mergeUses, toMediaUse, usedFiles } from "./media-uses";

const ROW = { id: "id-1", name: "Main", guild_id: null, server_name: null, asset_ids: ["a"] };
const IN_SERVER = { ...ROW, guild_id: "42", server_name: "My server" };

test("each place opens where it is edited", () => {
  const link = (use: MediaUse | null) => use && [use.kind, use.name, use.href];
  expect(link(toMediaUse({ ...ROW, kind: "overlay" }))).toEqual(["overlay", "Main", "/dashboard/overlays/id-1/edit"]);
  expect(link(toMediaUse({ ...ROW, kind: "widget" }))).toEqual(["widget", "Main", "/dashboard/widgets/id-1"]);
  expect(link(toMediaUse({ ...ROW, kind: "workflow" }))).toEqual(["workflow", "Main", "/dashboard/workflows/id-1"]);
  expect(link(toMediaUse({ ...IN_SERVER, kind: "discord_message" }))).toEqual([
    "discord",
    "Main in My server",
    "/dashboard/discord/42/messages/id-1",
  ]);
  expect(link(toMediaUse({ ...IN_SERVER, id: null, name: null, kind: "discord_welcome" }))).toEqual([
    "discord",
    "Welcome message in My server",
    "/dashboard/discord/42/welcome/message",
  ]);
  expect(link(toMediaUse({ ...IN_SERVER, id: null, name: null, kind: "discord_leave" }))).toEqual([
    "discord",
    "Leave message in My server",
    "/dashboard/discord/42/welcome/leave",
  ]);
  expect(link(toMediaUse({ ...IN_SERVER, id: null, name: null, kind: "discord_boost" }))).toEqual([
    "discord",
    "Boost message in My server",
    "/dashboard/discord/42/boost",
  ]);
  expect(link(toMediaUse({ ...IN_SERVER, id: null, name: null, kind: "discord_birthday" }))).toEqual([
    "discord",
    "Birthday message in My server",
    "/dashboard/discord/42/birthdays",
  ]);
  expect(link(toMediaUse({ ...IN_SERVER, id: null, name: null, kind: "discord_tickets" }))).toEqual([
    "discord",
    "Tickets in My server",
    "/dashboard/discord/42/tickets",
  ]);
  expect(toMediaUse({ ...ROW, kind: "something new" })).toBeNull();
});

test("a place found for two parts of a selection is one place", () => {
  const main: MediaUse = { kind: "overlay", name: "Main", href: "/main", assetIds: ["a"] };
  const other: MediaUse = { ...main, name: "Other", href: "/other" };
  expect(mergeUses([[main, other], [{ ...main, assetIds: ["b"] }]])).toEqual([{ ...main, assetIds: ["a", "b"] }, other]);
});

test("says which of the selected files a place uses", () => {
  const files = ["a", "b", "c"].map((id) => ({ id, file_name: `${id}.png` }) as UserAsset);
  const use: MediaUse = { kind: "overlay", name: "Main", href: "/main", assetIds: ["b"] };
  expect(usedFiles(use, files)).toBe("b.png");
  expect(usedFiles({ ...use, assetIds: ["c", "a", "b"] }, files)).toBe("a.png and 2 more");
});
