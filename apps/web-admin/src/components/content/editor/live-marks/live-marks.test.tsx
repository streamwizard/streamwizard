import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { act } from "react";
import type { Editor } from "@tiptap/react";
import type { Doc } from "@repo/cms";
import type { ContentDraft } from "@/lib/cms/draft";
import { doc, guideOf, section } from "@/lib/cms/editor/__fixtures__/guide";
import { installDom } from "@/lib/test-dom";
import type { ContentEditorProps } from "../content-editor";

// The marks in the margin of a post that is live, in the whole editor. That
// they say what the history says is in live-marks.test.ts, and where they are
// on the screen needs a real browser (e2e/live-marks.e2e.ts).

const dom = await installDom();
const navigation = { ...(await import("next/navigation")) };
mock.module("next/navigation", () => ({ ...navigation, useRouter: () => ({ push() {}, refresh() {} }) }));

const { postServer } = await import("@/lib/cms/editor/__fixtures__/post-server");
const content = await import("@/actions/cms/content");
const { stubEditorLookups } = await import("@/lib/cms/editor/__fixtures__/editor-lookups");
stubEditorLookups();
const { OpenEditor } = await import("../open-editor");

const LIVE = guideOf({ slug: "guide", summary: "What it is about." });
let server = postServer(LIVE);
let saved: ContentDraft | null = null;
spyOn(content, "saveDraftAction").mockImplementation(async (request) => {
  saved = structuredClone(request.draft) as ContentDraft;
  return server.save(request);
});

let props: Partial<ContentEditorProps> = {};
const show = (change: Partial<ContentEditorProps> = {}) => {
  props = { ...props, ...change };
  return dom.render(
    <OpenEditor
      {...({
        id: "11111111-1111-4111-8111-111111111111",
        type: "guide",
        status: "published",
        ...server.page(),
        initial: LIVE,
        live: { body: LIVE.body, sections: LIVE.sections },
        publishedSlug: "guide",
        publishedAt: "2026-01-01",
        planned: null,
        draftSavedAt: null,
        liveUrl: null,
        publishAt: null,
        scheduleNotice: null,
        scheduleCheckMs: null,
        wasPublic: true,
        futureBody: false,
        inTrash: false,
        review: { state: "none", reviewedAt: null, outdated: false },
        options: { authors: [], categories: [], tags: [], related: [] },
        images: {},
        linkablePosts: [],
        linkedComment: null,
        stats: null,
        siteUrl: null,
        readerCommentsOpen: false,
        proposals: [],
        ...props,
      } as unknown as ContentEditorProps)}
    />,
  );
};
const pause = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 600))));
/** With another draft than what is on the site. */
const open = async (change: Partial<ContentDraft>, more: Partial<ContentEditorProps> = {}) => {
  await show({ initial: guideOf({ ...LIVE, ...change }), ...more });
  await pause();
};
const marks = () => [...document.querySelectorAll<HTMLElement>("[data-live-mark]")].map((mark) => mark.getAttribute("aria-label")!);
const editorAt = (index: number) =>
  (document.querySelectorAll(".ProseMirror")[index] as unknown as { editor: Editor }).editor;
const type = (index: number, text: string) => act(async () => void editorAt(index).commands.insertContentAt(1, text));
const twoParagraphs = (first: string, second: string): Doc => ({ type: "doc", content: [...doc(first).content, ...doc(second).content] });
const key = (target: Element, name: string) =>
  act(async () => void target.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true })));
const toggleMarks = async () => {
  await key(dom.button("More actions"), "Enter");
  const item = document.querySelector<HTMLElement>("[role=menuitemcheckbox]")!;
  const was = item.getAttribute("aria-checked");
  await key(item, "Enter");
  return was;
};

beforeEach(() => {
  window.localStorage.clear();
  server = postServer(LIVE);
  saved = null;
  props = {};
});
afterEach(dom.unmount);
afterAll(async () => {
  mock.restore();
  mock.module("next/navigation", () => navigation);
  await dom.restore();
});

test("come a moment after typing, for the text it was typed in", async () => {
  await open({});
  expect(marks()).toEqual([]);
  await type(1, "More. ");
  expect(marks()).toEqual([]);
  await pause();
  expect(marks()).toEqual(["Changed paragraph"]);
  expect(document.querySelector("[role=toolbar][aria-label^='Section 1 text']")).not.toBeNull();
});

test("are there for every block and section that isn't the same", async () => {
  await open({
    body: twoParagraphs("Introduction", "And more of it, all new."),
    sections: [section(3), { ...section(1), title: "Renamed" }, section(7, "Something new")],
  });
  expect(marks().sort()).toEqual([
    "New paragraph",
    "New paragraph",
    "New section",
    "Other title · Moved down 1 place",
    "Removed section: Section 2",
  ]);
});

test("a folded section says that its text changed", async () => {
  await open({ sections: [section(1, "Other text"), section(2), section(3)] });
  expect(marks()).toEqual(["Changed paragraph"]);
  await dom.click("Fold section 1");
  expect(marks()).toContain("Changed text");
});

test("all go at once when the post is published, also what a pause still had to look at", async () => {
  await open({ body: doc("Another introduction") });
  expect(marks()).toHaveLength(1);
  // The page comes back with what is live now.
  const live = { body: doc("Another introduction"), sections: LIVE.sections };
  await show({ live, publishedAt: "2026-01-02" });
  expect(marks()).toEqual([]);
  await pause();
  expect(marks()).toEqual([]);
});

test("stay through a refresh of the page that isn't a new version", async () => {
  await open({ body: doc("Another introduction") });
  await show({ live: structuredClone({ body: LIVE.body, sections: LIVE.sections }) });
  expect(marks()).toEqual(["Changed paragraph"]);
});

test("aren't there for a post that isn't live, or with parts this version can't read", async () => {
  await open({ body: doc("Another introduction") }, { live: null, publishedAt: null, status: "draft" });
  expect(marks()).toEqual([]);
  await key(dom.button("More actions"), "Enter");
  expect(document.querySelector("[role=menuitemcheckbox]")).toBeNull();
  await dom.unmount();
  await open({ body: doc("Another introduction") }, { futureBody: true });
  expect(marks()).toEqual([]);
});

test("go when a save finds the post in the trash", async () => {
  await open({ body: doc("Another introduction") });
  expect(marks()).toHaveLength(1);
  server.trash();
  await type(0, "More. ");
  await act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true })));
  expect(marks()).toEqual([]);
});

test("the switch turns them off, and this device remembers it", async () => {
  await open({ body: doc("Another introduction") });
  expect(await toggleMarks()).toBe("true");
  expect(marks()).toEqual([]);
  await dom.unmount();
  await open({ body: doc("Another introduction") });
  expect(marks()).toEqual([]);
  expect(await toggleMarks()).toBe("false");
  await pause();
  expect(marks()).toEqual(["Changed paragraph"]);
});

test("are no edit: not in the text, a save or undo", async () => {
  await open({});
  let transactions = 0;
  await type(0, "More. ");
  const before = JSON.stringify(editorAt(0).getJSON());
  editorAt(0).on("transaction", () => void transactions++);
  await pause();
  expect(marks()).toEqual(["Changed paragraph"]);
  expect(transactions).toBe(0);
  expect(JSON.stringify(editorAt(0).getJSON())).toBe(before);
  expect(document.querySelector(".ProseMirror [data-live-mark]")).toBeNull();
  await act(async () => void editorAt(0).commands.undo());
  expect(editorAt(0).getText()).toBe("Introduction");
  await pause();
  expect(marks()).toEqual([]);
  await act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true })));
  expect(saved!.body.content).toEqual(LIVE.body.content);
});

test("go next to the mark of a publish check", async () => {
  await open({ body: doc("One — two") });
  expect(document.querySelectorAll(".ProseMirror [data-check-mark]")).toHaveLength(1);
  expect(marks()).toEqual(["Changed paragraph"]);
});

test("a click shows the difference, and closing it goes back to the mark", async () => {
  await open({ body: doc("Introduction for you") });
  await dom.click("Changed paragraph");
  const dialog = document.querySelector("[role=dialog]")!;
  expect(dialog.getAttribute("aria-label")).toBe("Changed paragraph");
  expect(dialog.querySelector("ins")!.textContent).toContain("for you");
  await key(document.activeElement!, "Escape");
  await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))));
  expect(document.querySelector("[role=dialog]")).toBeNull();
  expect(document.activeElement!.getAttribute("aria-label")).toBe("Changed paragraph");
});
