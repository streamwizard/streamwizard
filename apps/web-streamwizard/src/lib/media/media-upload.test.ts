import { describe, expect, it } from "bun:test";
import { filesFromEntries, folderPaths, libraryFolderName, partitionUploadable, type EntryLike } from "@/lib/media/media-upload";

// Plain objects rather than new File(): Bun's File appends ";charset=utf-8"
// to text types, which no browser does for a picked .json file.
const file = (name: string, type: string) => ({ name, type }) as File;
const loose = (...files: File[]) => files.map((f) => ({ file: f, folders: [] as string[] }));

const fileEntry = (f: File): EntryLike => ({
  isFile: true,
  isDirectory: false,
  file: (success) => success(f),
});

/** A folder whose reader returns its children in batches, then an empty batch. */
const dirEntry = (name: string, children: EntryLike[], batchSize = 2): EntryLike => ({
  isFile: false,
  isDirectory: true,
  name,
  createReader: () => {
    let offset = 0;
    return {
      readEntries: (success) => {
        const batch = children.slice(offset, offset + batchSize);
        offset += batch.length;
        success(batch);
      },
    };
  },
});

describe("partitionUploadable", () => {
  it("keeps media the library accepts and skips hidden and unsupported files", () => {
    const png = file("logo.png", "image/png");
    const mp3 = file("ding.mp3", "audio/mpeg");
    const lottie = file("spin.json", "application/json");
    const dsStore = file(".DS_Store", "");
    const pdf = file("readme.pdf", "application/pdf");
    const svg = file("icon.svg", "image/svg+xml");

    const { uploadable, skipped } = partitionUploadable(loose(png, dsStore, mp3, pdf, lottie, svg));
    expect(uploadable).toEqual(loose(png, mp3, lottie));
    expect(skipped).toEqual(loose(dsStore, pdf, svg));
  });

  it("skips what is in a hidden folder", () => {
    const hidden = { file: file("logo.png", "image/png"), folders: ["Pack", ".cache"] };
    expect(partitionUploadable([hidden])).toEqual({ uploadable: [], skipped: [hidden] });
  });
});

describe("partitionUploadable for a field", () => {
  it("only keeps the kinds the field takes", () => {
    const png = file("logo.png", "image/png");
    const mp3 = file("ding.mp3", "audio/mpeg");
    expect(partitionUploadable(loose(png, mp3), ["image"])).toEqual({ uploadable: loose(png), skipped: loose(mp3) });
  });
});

describe("partitionUploadable with fonts", () => {
  it("keeps a font the browser couldn't type", () => {
    const font = file("Brand.woff2", "");
    const ttf = file("Brand.ttf", "");
    const { uploadable, skipped } = partitionUploadable(loose(font, ttf));
    expect(uploadable).toEqual(loose(font));
    expect(skipped).toEqual(loose(ttf));
  });
});

describe("filesFromEntries", () => {
  it("walks nested folders and keeps where each file was, across every readEntries batch", async () => {
    const a = file("a.png", "image/png");
    const b = file("b.png", "image/png");
    const c = file("c.png", "image/png");
    const d = file("d.mp3", "audio/mpeg");
    const e = file("e.webm", "video/webm");

    const tree = [
      fileEntry(a),
      dirEntry("Alerts", [fileEntry(b), fileEntry(c), dirEntry("Raids", [fileEntry(d)]), fileEntry(e)], 2),
    ];
    expect(await filesFromEntries(tree)).toEqual([
      { file: a, folders: [] },
      { file: b, folders: ["Alerts"] },
      { file: c, folders: ["Alerts"] },
      { file: d, folders: ["Alerts", "Raids"] },
      { file: e, folders: ["Alerts"] },
    ]);
  });

  it("an empty folder gives no files", async () => {
    expect(await filesFromEntries([dirEntry("Empty", [])])).toEqual([]);
  });
});

describe("folders of an upload", () => {
  it("lists every folder once, and none for loose files", () => {
    const a = file("a.png", "image/png");
    const picked = [
      { file: a, folders: [] },
      { file: a, folders: ["Alerts"] },
      { file: a, folders: ["Alerts", "Raids"] },
      { file: a, folders: ["Alerts"] },
    ];
    expect(folderPaths(picked)).toEqual([["Alerts"], ["Alerts", "Raids"]]);
  });

  it("makes a name the library takes", () => {
    expect(libraryFolderName("  Sub sounds ")).toBe("Sub sounds");
    expect(libraryFolderName("a\u202Eb")).toBe("ab");
    expect([...libraryFolderName("🎉".repeat(80))]).toHaveLength(64);
    expect(libraryFolderName(" ")).toBe("Folder");
  });
});
