import { describe, expect, test } from "bun:test";
import type { MediaFolder, UserAsset } from "@/types/media";
import {
  afterMove,
  ALL_MEDIA,
  canMove,
  fileExtension,
  folderContents,
  folderPath,
  folderPathName,
  missingFolder,
  visibleFiles,
  visibleFolders,
  withoutExtension,
  type MediaView,
} from "./library";

const folder = (id: string, name: string, parent: string | null = null): MediaFolder => ({ id, name, parent_folder_id: parent });
const file = (id: string, over: Partial<UserAsset> = {}): UserAsset => ({
  id,
  file_name: `${id}.png`,
  mime_type: "image/png",
  size_bytes: 10,
  kind: "image",
  url: `https://cdn.example.com/${id}.png`,
  created_at: "2027-01-01T00:00:00Z",
  folder_id: null,
  ...over,
});

const library = {
  folders: [folder("alerts", "Alerts"), folder("raids", "Raids", "alerts"), folder("intro", "Intro"), folder("alerts2", "alerts 2")],
  files: [
    file("logo"),
    file("ding", { file_name: "Ding 10.mp3", kind: "audio", folder_id: "alerts", size_bytes: 30, created_at: "2027-01-03T00:00:00Z" }),
    file("horn", { file_name: "ding 2.mp3", kind: "audio", folder_id: "raids", size_bytes: 20, created_at: "2027-01-02T00:00:00Z" }),
    file("brand", { file_name: "Brand.woff2", kind: "font", folder_id: "raids" }),
  ],
};
const view = (over: Partial<MediaView> = {}): MediaView => ({ folderId: null, query: "", type: "all", sort: "newest", ...over });
const ids = (list: { id: string }[]) => list.map((one) => one.id);

describe("what a folder shows", () => {
  test("only its own files and folders, the folders by name", () => {
    expect(ids(visibleFiles(library, view()))).toEqual(["logo"]);
    expect(ids(visibleFiles(library, view({ folderId: "alerts" })))).toEqual(["ding"]);
    expect(ids(visibleFolders(library.folders, view()))).toEqual(["alerts", "alerts2", "intro"]);
    expect(ids(visibleFolders(library.folders, view({ folderId: "alerts" })))).toEqual(["raids"]);
  });

  test("a search looks through every folder, wherever you are", () => {
    const found = view({ folderId: "intro", query: " DING " });
    expect(ids(visibleFiles(library, found))).toEqual(["ding", "horn"]);
    expect(ids(visibleFolders(library.folders, view({ query: "raid" })))).toEqual(["raids"]);
  });

  test("a type looks in this folder and below, and shows no folders", () => {
    expect(ids(visibleFiles(library, view({ type: "audio" })))).toEqual(["ding", "horn"]);
    expect(ids(visibleFiles(library, view({ type: "audio", folderId: "raids" })))).toEqual(["horn"]);
    expect(ids(visibleFiles(library, view({ type: "audio", folderId: "intro" })))).toEqual([]);
    expect(ids(visibleFiles(library, view({ type: "more" })))).toEqual(["brand"]);
    expect(visibleFolders(library.folders, view({ type: "audio" }))).toEqual([]);
  });

  test("all media shows every file, and no folders", () => {
    expect(ids(visibleFiles(library, view({ folderId: ALL_MEDIA, sort: "name" })))).toEqual(["brand", "horn", "ding", "logo"]);
    expect(ids(visibleFiles(library, view({ folderId: ALL_MEDIA, type: "more" })))).toEqual(["brand"]);
    expect(visibleFolders(library.folders, view({ folderId: ALL_MEDIA }))).toEqual([]);
  });

  test("sorts by date, name and size", () => {
    const sounds = (sort: MediaView["sort"]) => ids(visibleFiles(library, view({ type: "audio", sort })));
    expect(sounds("oldest")).toEqual(["horn", "ding"]);
    expect(sounds("name")).toEqual(["horn", "ding"]);
    expect(sounds("size")).toEqual(["ding", "horn"]);
  });

  test("says what is in it", () => {
    expect(folderContents(library, "alerts")).toBe("1 file, 1 folder");
    expect(folderContents(library, "raids")).toBe("2 files");
    expect(folderContents(library, "intro")).toBe("Empty");
  });
});

describe("the way to a folder", () => {
  test("goes from the top down", () => {
    expect(folderPathName(library.folders, "raids")).toBe("Alerts / Raids");
    expect(folderPath(library.folders, null)).toEqual([]);
    expect(folderPath(library.folders, "gone")).toEqual([]);
  });

  test("folders that point at each other don't hang the page", () => {
    expect(ids(folderPath([folder("a", "A", "b"), folder("b", "B", "a")], "a"))).toEqual(["b", "a"]);
  });
});

describe("moving", () => {
  test("a folder can't go into itself or below itself", () => {
    const move = { assetIds: [], folderIds: ["alerts"] };
    expect(canMove(library, move, "alerts")).toBe(false);
    expect(canMove(library, move, "raids")).toBe(false);
    expect(canMove(library, move, "intro")).toBe(true);
  });

  test("a move to where it is already changes nothing", () => {
    expect(canMove(library, { assetIds: ["ding"], folderIds: [] }, "alerts")).toBe(false);
    expect(canMove(library, { assetIds: ["ding", "horn"], folderIds: [] }, "alerts")).toBe(true);
    expect(canMove(library, { assetIds: [], folderIds: ["intro"] }, null)).toBe(false);
  });

  test("shows the library as it will be", () => {
    const next = afterMove(library, { assetIds: ["logo"], folderIds: ["raids"] }, "intro");
    expect(folderContents(next, "intro")).toBe("1 file, 1 folder");
    expect(folderContents(library, "intro")).toBe("Empty");
  });
});

describe("folders for an upload", () => {
  test("finds the ones that are there, whatever their capitals", () => {
    expect(missingFolder(library.folders, null, ["ALERTS", "raids"])).toEqual({ done: true, folderId: "raids" });
  });

  test("names the first one to make", () => {
    expect(missingFolder(library.folders, null, ["Alerts", "Subs", "New"])).toEqual({ done: false, name: "Subs", parentId: "alerts" });
    expect(missingFolder(library.folders, "intro", ["Alerts"])).toEqual({ done: false, name: "Alerts", parentId: "intro" });
  });
});

test("a name and its extension", () => {
  expect(fileExtension("a.b.PNG")).toBe(".PNG");
  expect(fileExtension("no extension")).toBe("");
  expect(withoutExtension("My clip.webm")).toBe("My clip");
  expect(withoutExtension(".json")).toBe(".json");
});
