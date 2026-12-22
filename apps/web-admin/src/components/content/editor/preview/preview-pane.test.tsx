import { afterAll, afterEach, beforeEach, expect, mock, setSystemTime, spyOn, test } from "bun:test";
import { act } from "react";
import { installDom } from "@/lib/test-dom";
import { RENEW_PREVIEW_AFTER_MS } from "@/lib/cms/editor/preview-link";

const dom = await installDom();

const OPENED = Date.parse("2026-12-22T10:00:00Z");
let made = 0;
let extended: string[] = [];
let extension: () => Promise<{ error: string | null; extended: boolean }>;
const actions = await import("@/actions/cms/preview");
spyOn(actions, "createEditorPreviewLinkAction").mockImplementation(async () => {
  made++;
  return { error: null, url: `about:blank#link-${made}`, id: `link-${made}` };
});
spyOn(actions, "extendEditorPreviewLinkAction").mockImplementation(async (_post, id) => {
  extended.push(id);
  return extension();
});
const { PreviewPane } = await import("./preview-pane");

const flush = async () => true;
const show = (saves: number) =>
  dom.render(<PreviewPane contentId="post" flush={flush} reloadKey={saves} onClose={() => {}} />);
const frame = () => document.querySelector("iframe");
/** Coming back to the tab checks the link right away, like the timer does every minute. */
const lookAgainAt = (time: number) => {
  setSystemTime(time);
  return act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
};

beforeEach(() => {
  made = 0;
  extended = [];
  extension = async () => ({ error: null, extended: true });
  setSystemTime(OPENED);
});
afterEach(dom.unmount);
afterAll(async () => {
  setSystemTime();
  mock.restore();
  await dom.restore();
});

test("an open pane extends its own link and leaves the page alone", async () => {
  await show(0);
  const page = frame();
  expect(page?.getAttribute("src")).toBe("about:blank#link-1");

  await lookAgainAt(OPENED + 60_000);
  expect(extended).toEqual([]);
  await lookAgainAt(OPENED + RENEW_PREVIEW_AFTER_MS);
  expect(extended).toEqual(["link-1"]);
  expect(frame() === page).toBe(true);

  // Extended, so a save an hour later still loads the same link.
  setSystemTime(OPENED + RENEW_PREVIEW_AFTER_MS + 45 * 60_000);
  await show(1);
  expect(frame()?.getAttribute("src")).toBe("about:blank#link-1");
  expect(frame() === page).toBe(false);
  expect(made).toBe(1);
});

test("a link that stopped working gets replaced", async () => {
  await show(0);
  extension = async () => ({ error: null, extended: false });
  await lookAgainAt(OPENED + 3 * RENEW_PREVIEW_AFTER_MS);
  expect(frame()?.getAttribute("src")).toBe("about:blank#link-2");
});

test("no answer keeps the page and asks again", async () => {
  await show(0);
  const page = frame();
  extension = async () => {
    throw new Error("Failed to fetch");
  };
  await lookAgainAt(OPENED + RENEW_PREVIEW_AFTER_MS);
  expect(frame() === page).toBe(true);
  await lookAgainAt(OPENED + RENEW_PREVIEW_AFTER_MS + 60_000);
  expect(extended).toEqual(["link-1", "link-1"]);
  expect(made).toBe(1);
});

test("switches between the page and how it's shared, under the same link", async () => {
  const pick = (name: string) => {
    const option = [...document.querySelectorAll("button")].find((button) => button.textContent === name);
    return act(async () => option?.click());
  };
  const opensInTab = () => document.querySelector('a[target="_blank"]')?.getAttribute("href");
  await show(0);
  await pick("Sharing");
  expect(frame()?.getAttribute("src")).toBe("about:blank#link-1/sharing");
  expect(opensInTab()).toBe("about:blank#link-1/sharing");
  await pick("Sharing");
  expect(frame()?.getAttribute("src")).toBe("about:blank#link-1/sharing");
  await show(1);
  expect(frame()?.getAttribute("src")).toBe("about:blank#link-1/sharing");
  await pick("Page");
  expect(frame()?.getAttribute("src")).toBe("about:blank#link-1");
  expect(made).toBe(1);
});

test("another screen size keeps the page that's loaded", async () => {
  await show(0);
  const page = frame();
  await dom.click("Desktop, 1280 pixels wide");
  expect(dom.button("Desktop, 1280 pixels wide").getAttribute("aria-checked")).toBe("true");
  await dom.click("Phone, 390 pixels wide");
  expect(frame() === page).toBe(true);
  expect(made).toBe(1);
});
