import { expect, test } from "bun:test";
import { fileNameOf } from "./file-name";

test("a link shows as its readable file name", () => {
  expect(fileNameOf("https://cdn.test/u1/my%20sound.mp3")).toBe("my sound.mp3");
  expect(fileNameOf("horn.mp3")).toBe("horn.mp3");
  expect(fileNameOf("")).toBe("");
});

test("a stray % doesn't throw, which took the whole field down", () => {
  expect(fileNameOf("https://cdn.test/100%.png")).toBe("100%.png");
  expect(fileNameOf("https://cdn.test/%E0%A4%A.png")).toBe("%E0%A4%A.png");
});
