import { afterAll, afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { act } from "react";
import type { Editor } from "@tiptap/react";
import type { DocNode } from "@repo/cms";
import type { PostPlace } from "@repo/schemas/cms-preview-messages";
import { emptyDraft } from "@/lib/cms/draft";
import { installDom } from "@/lib/test-dom";
import { paragraph, text } from "../test-editor";

// A click in the preview and the cursor in the editor, with only the parts of
// the editor that have a place. The browser test does it with the real site.

const dom = await installDom();
const SITE = "https://site.example";
const actions = await import("@/actions/cms/preview");
spyOn(actions, "createEditorPreviewLinkAction").mockImplementation(async () => ({
  error: null,
  url: `${SITE}/preview/token`,
  id: "link",
}));
const { DraftOverview } = await import("../draft-overview");
const { RichTextEditor } = await import("../rich-text-editor");
const { TitleFields } = await import("../title-fields");
const { PreviewPane } = await import("./preview-pane");

const doc = (...content: DocNode[]) => ({ type: "doc" as const, content });
const image: DocNode = { type: "image", attrs: { assetId: "picture", src: "https://cdn.test/a.png", alt: "" } };
const list = (...items: string[]): DocNode => ({
  type: "bulletList",
  content: items.map((item) => ({ type: "listItem", content: [paragraph(text(item))] })),
});
const INTRO = doc(paragraph(text("Open OBS and add a browser source.")), list("Alerts", "Chat"), image);
const STEP = doc(paragraph(text("Paste the link from your dashboard.")));
const draft = { ...emptyDraft(), body: INTRO, sections: [{ id: "s-1", title: "Go live", anchor: null, body: STEP }] };
const flush = async () => true;
const unfold = mock();
const showSidebar = mock();
const nothing = () => {};

const block = (path: number[], start: string, over: object = {}): PostPlace => ({
  ...{ kind: "block", path, node: "paragraph", start },
  ...over,
});
const FIRST = block([0], "Open OBS and add a browser source.");
const CHAT = block([1, 1, 0], "Chat");
const LINK = block([0], "Paste the link from your dashboard.", { section: 0 });

const view = (index: number) => (document.querySelectorAll(".ProseMirror")[index] as unknown as { editor: Editor }).editor;
const page = () => document.querySelector("iframe")!.contentWindow as unknown as { postMessage: ReturnType<typeof mock> };
const receive = (data: unknown, over: object = {}) =>
  act(async () => {
    window.dispatchEvent(Object.assign(new Event("message"), { source: page(), origin: SITE, data, ...over }));
  });
const pick = (place: PostPlace, over?: object) => receive({ kind: "preview:pick", place }, over);
const shown = () => receive({ kind: "preview:shown", shows: { page: "draft", lockVersion: 1 } });
/** The place the preview was told last. */
const pointed = () => page().postMessage.mock.calls.at(-1)?.[0].place;
const until = async (done: () => boolean) => {
  for (let tries = 0; !done() && tries < 200; tries++) await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
  expect(done()).toBe(true);
};

/** Where the cursor is: which text, and what is before and after it in its block. */
const cursor = () => {
  const index = [...document.querySelectorAll(".ProseMirror")].findIndex((one) => one === document.activeElement);
  if (index === -1) return document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.id.replace(/^.*-/, "");
  const { $from } = view(index).state.selection;
  return [index, $from.parent.textContent, $from.parentOffset];
};

beforeEach(async () => {
  window.HTMLElement.prototype.scrollIntoView = nothing;
  await dom.render(
    <DraftOverview
      {...{ type: "guide", draft, images: {}, slugUse: null, linkablePosts: [], siteUrl: null, live: null, publishedAt: null }}
      onUnfold={unfold}
      onShowSidebar={showSidebar}
    >
      <TitleFields type="guide" title="Set up OBS" summary="" onTitle={nothing} onSummary={nothing} />
      <RichTextEditor initial={INTRO} onChange={nothing} placeholder="" label="Intro" />
      <input data-outline-section aria-label="Section 1 title" defaultValue="Go live" />
      <RichTextEditor initial={STEP} onChange={nothing} placeholder="" label="Section 1 text" section={0} />
      <button type="button">Elsewhere</button>
      <PreviewPane contentId="post" flush={flush} version={1} saving="saved" live={false} onClose={nothing} />
    </DraftOverview>,
  );
  Object.defineProperty(document.querySelector("iframe")!, "contentWindow", { value: { postMessage: mock() } });
});
afterEach(dom.unmount);
afterAll(async () => {
  mock.restore();
  await dom.restore();
});

describe("a click in the preview", () => {
  test("puts the cursor in that block, ready to type", async () => {
    for (const [place, at] of [
      [FIRST, [0, "Open OBS and add a browser source.", 0]],
      [CHAT, [0, "Chat", 0]],
      [LINK, [1, "Paste the link from your dashboard.", 0]],
      [{ kind: "field", field: "title" }, "Title"],
      [{ kind: "field", field: "summary" }, "summary"],
      [{ kind: "section", section: 0, start: "Go live" }, "Section 1 title"],
    ] as const) {
      await pick(place as PostPlace);
      expect(cursor()).toEqual(at as never);
    }
    await pick(block([2], "picture", { node: "image" }));
    expect(view(0).isActive("image")).toBe(true);
  });

  test("finds the block when the text changed since the last save", async () => {
    await act(async () => void view(0).commands.insertContentAt(0, { type: "paragraph", content: [{ type: "text", text: "New" }] }));
    await pick(FIRST);
    expect(cursor()).toEqual([0, "Open OBS and add a browser source.", 0]);
  });

  test("goes nowhere when the block is gone or another text by now", async () => {
    await pick(LINK);
    const before = cursor();
    await pick(block([0], "A paragraph that was removed from it."));
    await pick(block([7], "Not there"));
    await pick(block([0], "Paste the link from your dashboard.", { section: 1 }));
    await pick({ kind: "section", section: 3, start: "Removed" });
    expect(cursor()).toEqual(before as never);
  });

  test.each([
    ["another window", FIRST, { source: { postMessage: () => {} } }],
    ["another address", FIRST, { origin: "https://other.example" }],
    ["a place that is no place", { kind: "selector", selector: "button" }, {}],
    ["a field it can't point at", { kind: "field", field: "slug" }, {}],
  ])("isn't taken from %s", async (_who, place, over) => {
    await act(async () => dom.button("Elsewhere").focus());
    await pick(place as PostPlace, over);
    expect(document.activeElement?.textContent).toBe("Elsewhere");
  });

  test("changes nothing in the text", async () => {
    const before = [0, 1].map((index) => JSON.stringify(view(index).getJSON()));
    for (const place of [FIRST, CHAT, LINK]) await pick(place);
    expect([0, 1].map((index) => JSON.stringify(view(index).getJSON()))).toEqual(before);
  });
});

describe("the preview hears where the cursor is", () => {
  const putCursor = (index: number, pos: number) =>
    act(async () => void view(index).chain().setTextSelection(pos).focus(null, { scrollIntoView: false }).run());

  test("once for each block, at the exact address of the site", async () => {
    await putCursor(1, 1);
    await until(() => pointed() !== undefined);
    expect(page().postMessage.mock.calls).toEqual([[{ kind: "preview:point", place: LINK }, SITE]]);
    await putCursor(1, 5);
    await putCursor(0, 1);
    await until(() => pointed()?.section === undefined);
    expect(page().postMessage.mock.calls.map(([message]) => message.place)).toEqual([LINK, FIRST]);
  });

  test("in the title of the post or a section too, and not from elsewhere on the page", async () => {
    await act(async () => document.querySelector<HTMLElement>("[data-outline-section]")!.focus());
    await until(() => pointed()?.kind === "section");
    expect(pointed()).toEqual({ kind: "section", section: 0, start: "Go live" });
    await act(async () => dom.button("Elsewhere").focus());
    await act(async () => document.querySelector<HTMLElement>("textarea")!.focus());
    await until(() => pointed()?.kind === "field");
    expect(pointed()).toEqual({ kind: "field", field: "title" });
    expect(page().postMessage).toHaveBeenCalledTimes(2);
  });

  test("again with what it says now, when a new version is on screen there", async () => {
    await shown();
    expect(pointed()).toBeNull();
    await putCursor(1, 1);
    await until(() => pointed() !== null);
    await act(async () => void view(1).commands.insertContentAt(1, "Now: "));
    await shown();
    expect(pointed()).toEqual({ ...LINK, start: "Now: Paste the link from your dashboard." } as never);
  });
});
