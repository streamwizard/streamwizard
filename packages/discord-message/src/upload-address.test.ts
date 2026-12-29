import { expect, test } from "bun:test";
import { isUploadIn } from "./limits";

const FOLDER = "https://cdn.example/assets/1/";

test("only a plain address in the folder is an upload", () => {
  expect(isUploadIn(FOLDER, `${FOLDER}a.png`)).toBe(true);
  for (const address of [
    `${FOLDER}../2/a.png`,
    `${FOLDER}%2e%2e/2/a.png`,
    `${FOLDER}..\\2/a.png`,
    `${FOLDER}\n../2/a.png`,
    ` ${FOLDER}a.png`,
    "https:/cdn.example/assets/1/a.png",
    "https://CDN.example/assets/1/a.png",
    "/etc/passwd",
    "file:///etc/passwd",
  ]) {
    expect([address, isUploadIn(FOLDER, address)]).toEqual([address, false]);
  }
  expect(isUploadIn("http://cdn.example/", "http://cdn.example/a.png")).toBe(false);
});
