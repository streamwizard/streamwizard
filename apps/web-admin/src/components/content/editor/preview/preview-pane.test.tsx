import { afterAll, afterEach, beforeEach, describe, expect, mock, setSystemTime, spyOn, test } from "bun:test";
import { act } from "react";
import { installDom } from "@/lib/test-dom";
import { RENEW_PREVIEW_AFTER_MS } from "@/lib/cms/editor/preview-link";

const dom = await installDom();

const OPENED = Date.parse("2026-12-22T10:00:00Z");
let made = 0;
let site = "";
let extended: string[] = [];
let extension: () => Promise<{ error: string | null; extended: boolean }>;
const actions = await import("@/actions/cms/preview");
const nextLink: typeof actions.createEditorPreviewLinkAction = async () => {
  made++;
  return { error: null, url: `${site}#link-${made}`, id: `link-${made}` };
};
let link = nextLink;
spyOn(actions, "createEditorPreviewLinkAction").mockImplementation((post) => link(post));
spyOn(actions, "extendEditorPreviewLinkAction").mockImplementation(async (_post, id) => {
  extended.push(id);
  return extension();
});
const { PreviewPane } = await import("./preview-pane");

const flush = async () => true;
const show = (saves: number, live = false) =>
  dom.render(
    <PreviewPane contentId="post" flush={flush} version={saves} saving="saved" live={live} onClose={() => {}} />,
  );
const frame = () => document.querySelector("iframe");
const button = (name: string) => [...document.querySelectorAll("button")].find((found) => found.textContent === name);
/** Coming back to the tab checks the link right away, like the timer does every minute. */
const lookAgainAt = (time: number) => {
  setSystemTime(time);
  return act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
};

beforeEach(() => {
  made = 0;
  site = "about:blank";
  link = nextLink;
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

test("a save that can't get a new link shows up under the old one for as long as that works", async () => {
  await show(0);
  link = async () => ({ error: "No link today.", url: null, id: null });
  setSystemTime(OPENED + RENEW_PREVIEW_AFTER_MS + 60_000);
  const before = frame();
  await show(1);
  expect(frame()?.getAttribute("src")).toBe("about:blank#link-1");
  expect(frame() === before).toBe(false);
  expect(dom.text()).not.toContain("No link today.");

  setSystemTime(OPENED + 60 * 60_000);
  await show(2);
  expect(dom.text()).toContain("No link today.");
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

describe("the page in the pane", () => {
  const SITE = "https://site.example";
  const LATEST = "Showing your latest changes";
  const REFRESH = [{ kind: "preview:refresh" }, SITE];
  /** What it was asked for. It also hears where the cursor is (preview-places.test.tsx). */
  const asked = () => page().postMessage.mock.calls.filter(([message]) => message.kind === "preview:refresh");
  const ready = { kind: "preview:ready" };
  const shown = (lockVersion: number) => ({ kind: "preview:shown", shows: { page: "draft", lockVersion } });

  /** The window of the page that's in the frame now. The test DOM doesn't load one. */
  const page = () => {
    const element = frame()!;
    if (!element.contentWindow) Object.defineProperty(element, "contentWindow", { value: { postMessage: mock() } });
    return element.contentWindow as unknown as { postMessage: ReturnType<typeof mock> };
  };
  const receive = (data: unknown, over: object = {}) =>
    act(async () => {
      const event = Object.assign(new Event("message"), { source: page(), origin: SITE, data, ...over });
      window.dispatchEvent(event);
    });
  const open = async () => {
    await show(3);
    await receive(ready);
    await receive(shown(3));
  };
  beforeEach(() => {
    site = `${SITE}/preview/token`;
  });

  test("is asked for each new save and stays where it is", async () => {
    await open();
    expect(dom.text()).toContain(LATEST);
    const loaded = frame();
    await show(4);
    expect(asked()).toEqual([REFRESH]);
    expect(dom.text()).not.toContain(LATEST);
    await receive(shown(4));
    expect(dom.text()).toContain(LATEST);
    expect(frame() === loaded).toBe(true);
  });

  test.each([
    ["another window", { source: { postMessage: () => {} } }],
    ["another origin", { origin: "https://other.example" }],
  ])("isn't believed when the message comes from %s", async (_who, over) => {
    await show(3);
    await receive(ready, over);
    await receive(shown(3), over);
    expect(dom.text()).not.toContain(LATEST);
  });

  test("isn't believed when the message makes no sense", async () => {
    await open();
    await show(4);
    await receive({ kind: "preview:shown", shows: { page: "draft", lockVersion: "4" } });
    await receive("preview:shown");
    expect(dom.text()).not.toContain(LATEST);
  });

  test("isn't asked twice for the same save", async () => {
    await open();
    await show(4);
    await show(4);
    await receive(shown(4));
    expect(asked()).toHaveLength(1);
  });

  test("can be tried again after a new link couldn't be made", async () => {
    await open();
    link = async () => ({ error: "No link today.", url: null, id: null });
    extension = async () => ({ error: null, extended: false });
    await lookAgainAt(OPENED + RENEW_PREVIEW_AFTER_MS);
    expect(dom.text()).toContain("No link today.");
    expect(dom.text()).not.toContain("Updating…");

    link = nextLink;
    await act(async () => button("Try again")?.click());
    await receive(ready);
    await receive(shown(3));
    expect(dom.text()).toContain(LATEST);
    expect(dom.text()).not.toContain("No link today.");
  });

  test("gets a new link when its own stopped working", async () => {
    await open();
    await receive({ kind: "preview:shown", shows: { page: "stopped" } });
    expect(frame()?.getAttribute("src")).toBe(`${SITE}/preview/token#link-2`);
    await receive(ready);
    await receive(shown(3));
    expect(dom.text()).toContain(LATEST);
    expect(made).toBe(2);
  });

  test("can be the live version, until that is the same as the draft", async () => {
    await show(3, true);
    await receive({ ...ready, live: true });
    await receive(shown(3));
    await act(async () => button("Live")?.click());
    expect(frame()?.getAttribute("src")).toContain("/live");
    await receive({ ...ready, live: true });
    await receive({ kind: "preview:shown", shows: { page: "live" } });
    expect(dom.text()).toContain("what's on the site now");

    await show(4, false);
    expect(frame()?.getAttribute("src")).not.toContain("/live");
    expect(button("Live")).toBeUndefined();
  });

  test("has no live version to pick on a site without one", async () => {
    await show(3, true);
    await receive(ready);
    await receive(shown(3));
    expect(button("Live")).toBeUndefined();
  });

  test("has no live version to pick when it's the same as the draft", async () => {
    await show(3, false);
    await receive({ ...ready, live: true });
    expect(button("Live")).toBeUndefined();
  });
});
