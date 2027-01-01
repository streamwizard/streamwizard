import { afterEach, expect, spyOn, test } from "bun:test";
import { toCsv } from "./csv";
import { csvSeparator, saveCsv } from "./save-file";

const before = globalThis.document;
const create = spyOn(URL, "createObjectURL");
const revoke = spyOn(URL, "revokeObjectURL");
afterEach(() => {
  globalThis.document = before;
  create.mockRestore();
  revoke.mockRestore();
});

test("the file starts with the mark that makes Excel read it as UTF-8", async () => {
  const link = { href: "", download: "", click: () => {} };
  globalThis.document = { createElement: () => link } as never;
  let saved: Blob | undefined;
  create.mockImplementation((blob) => ((saved = blob as Blob), "blob:1"));
  revoke.mockReturnValue(undefined);
  saveCsv("numbers.csv", toCsv([["#🎮"]]));
  expect(link).toMatchObject({ href: "blob:1", download: "numbers.csv" });
  expect([...new Uint8Array(await saved!.arrayBuffer())]).toEqual([0xef, 0xbb, 0xbf, ...new TextEncoder().encode('"#🎮"\r\n')]);
});

test("a semicolon where people write 1,5", () => {
  expect(["en-US", "en-GB", "nl-NL", "de-DE"].map(csvSeparator)).toEqual([",", ",", ";", ";"]);
});
