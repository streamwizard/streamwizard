import { afterAll, afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { act } from "react";
import { flushSync } from "react-dom";
import type { Editor } from "@tiptap/react";
import type { Doc } from "@repo/cms";
import { emptyDraft, type ContentDraft } from "@/lib/cms/draft";
import { installDom } from "@/lib/test-dom";

const dom = await installDom();

// A key press in a guide renders the section it is in. The others, each with a
// whole text editor, have to stay out of it, or typing slows down with every
// section. This counts renders, because timings differ too much between machines.

const navigation = { ...(await import("next/navigation")) };
mock.module("next/navigation", () => ({ ...navigation, useRouter: () => ({ push() {}, refresh() {} }) }));

let saved: ContentDraft[] = [];
/** What someone else saved in the meantime: the next save finds it. */
let theirs: ContentDraft | null = null;
const content = await import("@/actions/cms/content");
spyOn(content, "saveDraftAction").mockImplementation(async ({ draft, contentVersion }) => {
  if (theirs) {
    const found = { draft: theirs, images: {}, names: {}, by: "Ann", own: false, savedAt: null };
    theirs = null;
    const versions = { lockVersion: 50, contentVersion: 50 };
    return {
      ...versions,
      error: "Someone else saved this post.",
      conflict: true,
      final: true,
      savedAt: null,
      removed: 0,
      leftOut: null,
      theirs: { ...found, ...versions },
    };
  }
  saved.push(structuredClone(draft) as ContentDraft);
  return {
    error: null,
    conflict: false,
    final: false,
    lockVersion: saved.length,
    contentVersion: contentVersion + 1,
    savedAt: null,
    removed: 0,
    leftOut: null,
  };
});

const { stubEditorLookups } = await import("@/lib/cms/editor/__fixtures__/editor-lookups");
stubEditorLookups();

/** The number of a section, each time it renders. */
let cards: number[] = [];
const menu = await import("./sections/section-menu");
const { SectionMenu } = menu;
spyOn(menu, "SectionMenu").mockImplementation((props) => {
  cards.push(props.number);
  return SectionMenu(props);
});
/** The same for the text editors. */
let editors: Editor[] = [];
const inserter = await import("./blocks/block-inserter");
spyOn(inserter, "BlockInserter").mockImplementation(({ editor }) => {
  editors.push(editor);
  return <></>;
});

/** How often the outline beside the text rendered. */
let outlines = 0;
const outline = await import("./editor-outline");
const { EditorOutline } = outline;
spyOn(outline, "EditorOutline").mockImplementation((props) => {
  outlines++;
  return EditorOutline(props);
});

const { ContentEditor } = await import("./content-editor");
type EditorProps = React.ComponentProps<typeof ContentEditor>;

const paragraph = (text: string): Doc => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});
const guide = (): ContentDraft => ({
  ...emptyDraft(),
  title: "Set up OBS",
  slug: "set-up-obs",
  body: paragraph("Intro."),
  sections: ["one", "two", "three", "four"].map((name, index) => ({
    id: `33333333-3333-4333-8333-33333333333${index}`,
    title: `Step ${name}`,
    anchor: `step-${name}`,
    body: paragraph(`Text ${name}.`),
  })),
});
const OPTIONS = { authors: [], categories: [], tags: [], related: [] };
const IMAGES = {};

const open = (live: EditorProps["live"] = null) =>
  dom.render(
    <ContentEditor
      id="11111111-1111-4111-8111-111111111111"
      type="guide"
      status="draft"
      lockVersion={0}
      contentVersion={0}
      initial={guide()}
      publishedSlug={null}
      wasPublic={false}
      liveUrl={null}
      publishAt={null}
      planned={null}
      publishedAt={live && "2026-01-01"}
      live={live}
      scheduleNotice={null}
      scheduleCheckMs={null}
      futureBody={false}
      inTrash={false}
      draftSavedAt={null}
      review={{ state: "none", reviewedAt: null, outdated: false }}
      stats={null}
      linkedComment={null}
      options={OPTIONS}
      images={IMAGES}
      linkablePosts={[]}
      siteUrl={null}
      readerCommentsOpen={false}
      beside={false}
      setBeside={() => {}}
      focused={false}
      setFocused={() => {}}
      replaceDraft={() => {}}
      replacing={false}
      proposals={[]}
    />,
  );
/** The text editors in page order: the intro, then the sections. */
const editorAt = (index: number) =>
  (document.querySelectorAll(".ProseMirror")[index] as unknown as { editor: Editor }).editor;
const type = (index: number, text: string) => editorAt(index).commands.insertContentAt(1, text);
const shortcut = (key: string) =>
  window.dispatchEvent(new KeyboardEvent("keydown", { key, ctrlKey: true, cancelable: true }));
const textsOf = (draft: ContentDraft) =>
  draft.sections.map((section) => JSON.stringify(section.body).match(/"text":"(.*?)"/)![1]);
const texts = () => textsOf(saved.at(-1)!);

beforeEach(async () => {
  saved = [];
  theirs = null;
  window.localStorage.clear();
  await open();
  cards = [];
  editors = [];
  outlines = 0;
});
afterEach(dom.unmount);
afterAll(async () => {
  mock.restore();
  mock.module("next/navigation", () => navigation);
  await dom.restore();
});

test("typing in a section renders that section only, no text editor and no outline", async () => {
  for (const letter of "abc") await act(async () => void type(2, letter));
  expect(new Set(cards)).toEqual(new Set([2]));
  expect(editors).toHaveLength(0);
  expect(outlines).toBe(0);
});

test("a block that gets a mark in the margin renders no other section and no text editor", async () => {
  await act(async () => void type(2, "One — two. "));
  expect(document.querySelectorAll(".ProseMirror [data-check-mark]").length).toBe(1);
  expect(new Set(cards)).toEqual(new Set([2]));
  expect(editors).toHaveLength(0);
});

test("marking what isn't on the site yet renders no section and no text editor", async () => {
  await dom.unmount();
  const { body, sections } = guide();
  await open({ body, sections });
  await act(async () => void type(2, "More. "));
  cards = [];
  editors = [];
  await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 600))));
  expect(document.querySelectorAll("[data-live-mark=changed]")).toHaveLength(1);
  expect(cards).toEqual([]);
  expect(editors).toHaveLength(0);
});

test("typing in the intro renders no section", async () => {
  await act(async () => void type(0, "a"));
  expect(cards).toEqual([]);
  expect(editors).toHaveLength(0);
});

test("a new heading changes the outline, not the other sections", async () => {
  await act(async () => void editorAt(3).chain().insertContentAt(0, "<h3>Windows</h3>").run());
  expect(dom.text()).toContain("Windows");
  expect(outlines).toBeGreaterThan(0);
  expect(new Set(cards)).toEqual(new Set([3]));
  expect(editors).toHaveLength(0);
});

test("moving a section keeps what was typed in the others since", async () => {
  await act(async () => void type(1, "A "));
  await act(async () => void type(4, "D "));
  await dom.click("Move section 3 up");
  await dom.click("Move section 1 down");
  await act(async () => void shortcut("s"));
  expect(texts()).toEqual(["Text three.", "A Text one.", "Text two.", "D Text four."]);
  await act(async () => void type(2, "B "));
  await act(async () => void shortcut("s"));
  expect(texts()).toEqual(["Text three.", "B A Text one.", "Text two.", "D Text four."]);
});

describe("someone else's save", () => {
  const change = (draft: ContentDraft): ContentDraft => ({
    ...draft,
    title: "Set up OBS Studio",
    excerpt: "Their excerpt.",
    body: paragraph("Their intro."),
    sections: draft.sections.map((section, index) =>
      index === 1
        ? { ...section, title: "Their step", body: paragraph("Five words are in here.") }
        : section,
    ),
  });
  const wordsOf = (index: number) =>
    document.querySelectorAll("[data-section-id]")[index]!.textContent!.match(/(\d+) words?/)?.[1];

  test("shows in every part, next to what was typed here", async () => {
    await act(async () => void type(1, "Mine. "));
    theirs = change(guide());
    await act(async () => void shortcut("s"));

    // The text editors.
    expect([0, 1, 2, 3, 4].map((index) => editorAt(index).getText().trim())).toEqual([
      "Their intro.",
      "Mine. Text one.",
      "Five words are in here.",
      "Text three.",
      "Text four.",
    ]);
    // The section's own fields and count, and what is beside the text.
    expect(document.querySelector<HTMLInputElement>('[aria-label="Section 2 title"]')!.value).toBe("Their step");
    expect(wordsOf(1)).toBe("5");
    expect(document.querySelector("aside")!.textContent).toContain("Their step");
    const details = [...document.querySelectorAll("[role=tab]")].find((tab) => tab.textContent!.startsWith("Details"))!;
    await act(async () => void details.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    expect(document.querySelector<HTMLTextAreaElement>("aside textarea")!.value).toBe("Their excerpt.");
  });

  test("is what typing goes on from, in one section at a time", async () => {
    theirs = change(guide());
    await act(async () => void type(1, "Mine. "));
    await act(async () => void shortcut("s"));
    cards = [];
    editors = [];
    await act(async () => void type(2, "More. "));
    expect(new Set(cards)).toEqual(new Set([2]));
    expect(editors).toHaveLength(0);
    await act(async () => void shortcut("s"));
    expect(texts()).toEqual(["Mine. Text one.", "More. Five words are in here.", "Text three.", "Text four."]);
  });
});

// The outline, counts and checks come a moment after a key press. What was typed may not wait for them.
describe("before the rest of the screen has followed", () => {
  const scope = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  /** One key press as a browser does it: act() would also finish everything that comes later. */
  const press = async (then: () => unknown) => {
    scope.IS_REACT_ACT_ENVIRONMENT = false;
    flushSync(() => void editorAt(1).chain().insertContentAt(0, "<h3>Zeta</h3>").insertContentAt(0, "<p>New.</p>").run());
    const outline = document.querySelector("aside")!.textContent;
    scope.IS_REACT_ACT_ENVIRONMENT = true;
    expect(outline).not.toContain("Zeta");
    await act(async () => void (await then()));
  };

  test("Save version sends it", async () => {
    await press(() => shortcut("s"));
    expect(texts()[0]).toBe("New.");
    expect(saved).toHaveLength(1);
  });

  test("leaving the page keeps it in this browser", async () => {
    await press(() => window.dispatchEvent(new Event("pagehide")));
    const copies = Object.values({ ...window.localStorage }).flatMap((raw) => JSON.parse(String(raw)).draft ?? []);
    expect(copies.map((draft) => textsOf(draft)[0])).toEqual(["New."]);
  });

  test("closing the editor saves it", async () => {
    await press(() => dom.unmount());
    expect(texts()[0]).toBe("New.");
  });
});
