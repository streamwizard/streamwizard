import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { act } from "react";
import type { CmsMediaItem } from "@/lib/cms/media/media-items";
import { installDom } from "@/lib/test-dom";
import type { UploadOptions } from "../upload-image";

// Several files at once, on screen. What goes next is tested with the queue.

const dom = await installDom();

const image = (id: string, alt = ""): CmsMediaItem => ({
  ...{ id, url: `https://cdn.example/cms/${id}`, fileName: id, mimeType: "image/png", sizeBytes: 1, width: 4, height: 3 },
  ...{ alt, decorative: false, focus: { x: 50, y: 50 }, createdAt: "2026-12-22T10:00:00Z" },
});

type Answer = { error: string | null; asset: CmsMediaItem | null };
let asked: { name: string; options: UploadOptions; answer: (answer: Answer | Error) => Promise<void> }[] = [];
spyOn(await import("../upload-image"), "uploadCmsImage").mockImplementation(
  (file, options) =>
    new Promise((resolve, reject) => {
      const answer = (one: Answer | Error) =>
        act(async () => void (one instanceof Error ? reject(one) : resolve(one)));
      asked.push({ name: file.name, options, answer });
    }),
);
spyOn(await import("../fingerprint"), "fingerprintOf").mockImplementation((file) => file.text());
let library: Record<string, CmsMediaItem> = {};
spyOn(await import("@/actions/cms/media"), "findCmsImageAction").mockImplementation(async ({ fingerprint }) => ({
  error: null,
  asset: library[fingerprint] ?? null,
}));
const { UploadSeveralDialog } = await import("./upload-several-dialog");

let events: string[] = [];
const file = (name: string) => new File([name], name, { type: "image/png" });
const drop = (...names: string[]) =>
  act(async () => {
    const event = new Event("drop", { bubbles: true, cancelable: true });
    Object.assign(event, { dataTransfer: { types: ["Files"], files: names.map(file) } });
    document.body.dispatchEvent(event);
    events.push(event.defaultPrevented ? "taken" : "opened in the tab");
  });
/** Whether the browser would ask before the tab closes. */
const asksToStay = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
const status = () => document.querySelector('[role="status"]')!.textContent;

beforeEach(async () => {
  asked = [];
  library = {};
  events = [];
  await dom.render(
    <UploadSeveralDialog onClose={() => events.push("closed")} onFillAlt={() => events.push("alt text")} />,
  );
});
afterEach(dom.unmount);
afterAll(async () => {
  mock.restore();
  await dom.restore();
});

test("takes files dropped anywhere, without alt text for now", async () => {
  await drop("a.png", "b.png");
  expect(events).toEqual(["taken"]);
  expect(asked.map(({ name }) => name)).toEqual(["a.png", "b.png"]);
  expect(asked[0]!.options).toMatchObject({ altLater: true, purpose: "content" });
});

test("shows an error with its file, and tries that one again", async () => {
  await drop("a.png", "b.png");
  await asked[0]!.answer({ error: "That image is too big.", asset: null });
  await asked[1]!.answer(new TypeError("Failed to fetch"));
  const [first, second] = [...document.querySelectorAll("li")].map((row) => row.textContent);
  expect(first).toContain("That image is too big.");
  expect(second).toContain("b.png");
  expect(second).not.toContain("too big");
  expect(status()).toBe("0 of 2 uploaded, 2 failed");
  await dom.click("Try a.png again");
  await asked[2]!.answer({ error: null, asset: image("a.png") });
  expect(asked[2]!.name).toBe("a.png");
  expect(status()).toBe("1 of 2 uploaded, 1 failed");
});

test("Escape doesn't stop them, Cancel does, and the tab asks before it closes", async () => {
  const escape = () =>
    act(async () => void document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  await drop("a.png", "b.png");
  await escape();
  expect(events).toEqual(["taken"]);
  expect(asksToStay()).toBe(true);
  await dom.click("Cancel b.png");
  expect(status()).toBe("0 of 2 uploaded, 1 cancelled");
  await dom.click("Cancel all");
  expect(status()).toBe("0 of 2 uploaded, 2 cancelled");
  expect(asked.map(({ options }) => options.signal!.aborted)).toEqual([true, true]);
  expect(asksToStay()).toBe(false);
  await escape();
  expect(events).toEqual(["taken", "closed"]);
});

test("offers the one in the library, like a single upload does", async () => {
  library = { "a.png": image("old.png", "OBS settings") };
  await drop("a.png");
  expect(dom.text()).toContain("This image is already in the library.");
  expect(dom.text()).toContain("Its alt text is “OBS settings”.");
  await dom.click("Use it");
  expect(status()).toBe("0 of 1 uploaded, 1 already in the library");
  expect(asked).toEqual([]);
});

test("goes on with the alt text once everything is in", async () => {
  await drop("a.png", "b.png");
  await asked[0]!.answer({ error: null, asset: image("a.png") });
  expect(dom.button("Write alt text").disabled).toBe(true);
  await asked[1]!.answer({ error: null, asset: image("b.png") });
  await dom.click("Write alt text");
  expect(events).toEqual(["taken", "alt text"]);
});

test("leaving the page stops what is running", async () => {
  await drop("a.png");
  await dom.unmount();
  expect(asked[0]!.options.signal!.aborted).toBe(true);
});
