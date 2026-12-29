import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { act } from "react";
import type { Editor } from "@tiptap/react";
import { emptyDraft, type ContentDraft, type ContentType } from "@/lib/cms/draft";
import { doc, section } from "@/lib/cms/editor/__fixtures__/guide";
import { installDom } from "@/lib/test-dom";
import type { ContentEditorProps } from "./content-editor";

// Focus mode in the whole editor: what goes, what stays, and what turns it off.
// Where the text is on the screen needs a real browser, so it isn't tested here.

const dom = await installDom();
const navigation = { ...(await import("next/navigation")) };
mock.module("next/navigation", () => ({ ...navigation, useRouter: () => ({ push() {}, refresh() {} }) }));

const { postServer } = await import("@/lib/cms/editor/__fixtures__/post-server");
const content = await import("@/actions/cms/content");
const { stubEditorLookups } = await import("@/lib/cms/editor/__fixtures__/editor-lookups");
stubEditorLookups();
const preview = await import("@/actions/cms/preview");
const link = spyOn(preview, "createEditorPreviewLinkAction").mockImplementation(async () => ({
  error: null,
  url: "https://site.test/preview/token",
  id: "link",
}));
const { OpenEditor } = await import("./open-editor");

const GUIDE: ContentDraft = {
  ...emptyDraft(),
  title: "A guide",
  slug: "a-guide",
  summary: "What it is about.",
  body: doc("The intro."),
  sections: [section(1), section(2)],
};
let server = postServer(GUIDE);
let signedOut = false;
spyOn(content, "saveDraftAction").mockImplementation(async (request) => {
  if (signedOut) throw new Error("Not signed in");
  return server.save(request);
});

const open = (change: Partial<ContentEditorProps> = {}, type: ContentType = "guide") =>
  dom.render(
      <OpenEditor
        {...({
          id: "11111111-1111-4111-8111-111111111111",
          type,
          status: "draft",
          ...server.page(),
          initial: GUIDE,
          publishedSlug: null,
          publishedAt: null,
          planned: null,
          live: null,
          draftSavedAt: null,
          liveUrl: null,
          publishAt: null,
          scheduleNotice: null,
          scheduleCheckMs: null,
          wasPublic: false,
          futureBody: false,
          review: { state: "none", reviewedAt: null, outdated: false },
          options: { authors: [], categories: [], tags: [], related: [] },
          images: {},
          linkablePosts: [],
          linkedComment: null,
          stats: null,
          siteUrl: null,
          readerCommentsOpen: false,
          proposals: [],
          ...change,
        } as unknown as ContentEditorProps)}
      />,
  );

const wait = () => new Promise((resolve) => setTimeout(resolve, 60));
const on = () => dom.button("Focus mode").getAttribute("aria-pressed") === "true";
const press = (key: string, held: KeyboardEventInit = {}, target: Element = document.activeElement ?? document.body) =>
  act(async () => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...held }));
    await wait();
  });
const toggle = (target?: Element) => press("Enter", { ctrlKey: true, shiftKey: true }, target);
const editorAt = (index: number) =>
  (document.querySelectorAll(".ProseMirror")[index] as unknown as { editor: Editor }).editor;
const side = () => document.querySelector<HTMLElement>("[data-side-column]")!;

beforeEach(() => {
  window.localStorage.clear();
  server = postServer(GUIDE);
  signedOut = false;
  link.mockClear();
});
afterEach(dom.unmount);
afterAll(async () => {
  mock.restore();
  mock.module("next/navigation", () => navigation);
  await dom.restore();
});

test("the keys and the button turn it on and off, and the cursor stays where it is", async () => {
  await open();
  const editors = [0, 1, 2].map(editorAt);
  await act(async () => {
    editorAt(1).commands.setTextSelection(3);
    editorAt(1).view.focus();
    await wait();
  });
  await toggle();
  expect(on()).toBe(true);
  expect(document.querySelector("[data-focus-mode]")).not.toBeNull();
  await act(async () => editorAt(1).commands.insertContent("X"));
  await dom.click("Focus mode");
  expect(on()).toBe(false);
  expect(document.querySelector("[data-focus-mode]")).toBeNull();
  expect([0, 1, 2].map((index) => editorAt(index) === editors[index])).toEqual([true, true, true]);
  expect(editorAt(1).getText().trim()).toBe("TeXxt 1");
  expect(document.activeElement).toBe(editorAt(1).view.dom);
});

test("the button doesn't take the focus from the text", async () => {
  await open();
  const event = new window.Event("mousedown", { bubbles: true, cancelable: true });
  await act(async () => void dom.button("Focus mode").dispatchEvent(event));
  expect(event.defaultPrevented).toBe(true);
});

test("Escape leaves it on, and so do the keys in a menu or a dialog", async () => {
  await open();
  await toggle(editorAt(0).view.dom);
  await press("Escape", {}, editorAt(0).view.dom);
  await press("Escape", {}, document.body);
  expect(on()).toBe(true);
  await press("h", { ctrlKey: true }, document.body);
  const dialog = document.querySelector("[role=dialog]")!;
  await toggle(dialog.querySelector("input")!);
  expect(on()).toBe(true);
  await press("Escape", {}, dialog.querySelector("input")!);
  await dom.until(() => document.querySelector("[role=dialog]") === null);
  expect(on()).toBe(true);
});

test("the menu's own shortcut doesn't reach the menu while that is hidden", async () => {
  await open();
  const seen: boolean[] = [];
  const menu = (event: KeyboardEvent) => void seen.push(event.defaultPrevented);
  window.addEventListener("keydown", menu);
  await press("b", { ctrlKey: true }, document.body);
  await toggle(document.body);
  await press("b", { ctrlKey: true }, document.body);
  window.removeEventListener("keydown", menu);
  expect(seen).toEqual([false, true, true]);
});

test("someone who was in the settings goes on in the text", async () => {
  await open();
  const tab = side().querySelector<HTMLElement>("[role=tab]")!;
  await act(async () => tab.focus());
  await toggle();
  expect(document.activeElement).toBe(editorAt(0).view.dom);
});

test("an open preview is hidden, not closed or loaded again", async () => {
  await open();
  await dom.click("Preview next to the editor");
  await dom.until(() => document.querySelector("iframe") !== null);
  const page = document.querySelector("iframe");
  await toggle();
  expect(side().className).toContain("invisible");
  expect(dom.button("Preview next to the editor").getAttribute("aria-pressed")).toBe("false");
  // Asking for the preview is asking for what focus mode hides.
  await dom.click("Preview next to the editor");
  expect(on()).toBe(false);
  expect(side().className).not.toContain("invisible");
  expect(document.querySelector("iframe") === page).toBe(true);
  expect(link).toHaveBeenCalledTimes(1);
});

test("a check about the text leaves it on, one about a setting turns it off", async () => {
  await open({ initial: { ...GUIDE, sections: [section(1), section(2, "Text", "")] } });
  const focus = () => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent;
  const jump = async (words: string, to: string) => {
    await dom.click("Publish");
    const check = () =>
      [...document.querySelectorAll<HTMLElement>("[role=dialog] [data-check-jump]")].find((one) => one.textContent!.includes(words));
    await dom.until(() => check() !== undefined);
    await act(async () => check()!.click());
    await dom.until(() => focus() === to);
  };
  await toggle(document.body);
  await jump("title", "Section 2 title");
  expect(on()).toBe(true);
  await jump("author", "Add authors");
  expect(on()).toBe(false);
});

test("a post in the trash says so in the bar", async () => {
  await open({ inTrash: true });
  const inBar = () => document.querySelector("[data-focused]")?.textContent ?? "";
  await toggle(document.body);
  expect(on()).toBe(true);
  expect(inBar()).toContain("This post is in the trash.");
  await act(async () => document.querySelector<HTMLElement>('[title="This post is in the trash."]')!.click());
  expect(document.activeElement?.textContent).toBe("Restore");
});

test("a save that is refused over the sign-in says so in the bar, next to the save status", async () => {
  await open();
  await toggle(document.body);
  signedOut = true;
  await act(async () => void editorAt(0).commands.insertContent("More. "));
  await press("s", { ctrlKey: true });
  const bar = () => document.querySelector("[data-focused]")!.textContent;
  await dom.until(() => bar().includes("You're signed out."));
  expect(bar()).toContain("Couldn't save");
});

test("a conflict says so in the bar", async () => {
  await open();
  await toggle(document.body);
  const change = (text: string) => (draft: ContentDraft) => ({ ...draft, body: doc(text) });
  server.someoneSaves(change("Something else."));
  await act(async () => void editorAt(0).commands.insertContent("More. "));
  await press("s", { ctrlKey: true });
  await dom.until(() => document.querySelector("[data-focused]")!.textContent.includes("changed somewhere else too"));
  expect(on()).toBe(true);
});
