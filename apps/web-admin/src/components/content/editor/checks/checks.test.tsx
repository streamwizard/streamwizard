import { afterAll, afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { act } from "react";
import type { Editor } from "@tiptap/react";
import type { DocNode } from "@repo/cms";
import { emptyDraft, type ContentDraft, type ContentType } from "@/lib/cms/draft";
import { installDom } from "@/lib/test-dom";
import type { ContentEditorProps } from "../content-editor";
import { paragraph, table, text } from "../test-editor";

// Clicking a check in the whole editor, and the errors under its fields. What
// scrolls where on the screen needs a real browser.

const dom = await installDom();

const navigation = { ...(await import("next/navigation")) };
mock.module("next/navigation", () => ({ ...navigation, useRouter: () => ({ push() {}, refresh() {} }) }));
const { postServer } = await import("@/lib/cms/editor/__fixtures__/post-server");
const content = await import("@/actions/cms/content");
let server = postServer();
const save = spyOn(content, "saveDraftAction").mockImplementation(async (request) => server.save(request));
const { stubEditorLookups } = await import("@/lib/cms/editor/__fixtures__/editor-lookups");
stubEditorLookups();
const { ContentEditor } = await import("../content-editor");

const id = (n: number) => `33333333-3333-4333-8333-33333333333${n}`;
const section = (n: number, title: string, ...body: DocNode[]) => ({
  id: id(n),
  title,
  anchor: null,
  body: { type: "doc" as const, content: body },
});
const image: DocNode = { type: "image", attrs: { assetId: id(9), src: "https://cdn.test/a.png", alt: "" } };
const COMPLETE: Partial<ContentDraft> = {
  title: "Set up OBS",
  slug: "set-up-obs",
  excerpt: "Everything you need to go live with OBS, step by step.",
  summary: "Install OBS.",
  coverAssetId: id(8),
  authorIds: [id(7)],
  categoryIds: [id(6)],
  difficulty: "beginner",
};
const COVER = { url: "https://cdn.test/c.png", alt: "OBS", decorative: false, mimeType: "image/png", focus: { x: 50, y: 50 } };

const open = (type: ContentType, draft: Partial<ContentDraft>, change: Partial<ContentEditorProps> = {}) =>
  dom.render(
    <ContentEditor
      {...({
        id: "11111111-1111-4111-8111-111111111111",
        type,
        status: "draft",
        ...server.page(),
        initial: { ...emptyDraft(), ...draft },
        publishedSlug: null,
        publishedAt: null,
        live: null,
        draftSavedAt: null,
        liveUrl: null,
        publishAt: null,
        planned: null,
        scheduleNotice: null,
        scheduleCheckMs: null,
        wasPublic: false,
        futureBody: false,
        review: { state: "none", reviewedAt: null, outdated: false },
        options: { authors: [], categories: [], tags: [], related: [] },
        images: { [id(8)]: COVER },
        linkablePosts: [],
        linkedComment: null,
        stats: null,
        siteUrl: null,
        replacing: false,
        beside: false,
        setBeside: () => {},
        focused: false,
        setFocused: () => {},
        replaceDraft: () => {},
        readerCommentsOpen: false,
        proposals: [],
        ...change,
      } as unknown as ContentEditorProps)}
    />,
  );

/** The text editors in page order: the intro or body, then the sections. */
const editorAt = (index: number) =>
  (document.querySelectorAll(".ProseMirror")[index] as unknown as { editor: Editor }).editor;
const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 60))));
const tabOf = (name: string) => [...document.querySelectorAll("[role=tab]")].find((tab) => tab.textContent!.startsWith(name))!;
const openTab = (name: string) =>
  act(async () => void tabOf(name).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
const checkOf = (words: string) => {
  const found = [...document.querySelectorAll<HTMLElement>("[data-check-jump]")].find((one) => one.textContent!.includes(words));
  if (!found) throw new Error(`no check "${words}" in: ${dom.text()}`);
  return found;
};
const clickCheck = async (words: string) => {
  await act(async () => checkOf(words).click());
  await settle();
};
/** What has the focus, by its label. */
const focused = () => {
  const one = document.activeElement!;
  const label = one.id && document.querySelector(`label[for="${one.id}"]`)?.textContent;
  return one.getAttribute("aria-label") ?? (label || one.textContent);
};
// Not the element: printing one when a test fails takes half a minute.
const inText = (index: number) => document.activeElement === editorAt(index).view.dom;
const errorOf = (field: string) => document.querySelector(`[data-check-field="${field}"] [id$="-error"]`)?.textContent;
const dialogs = () => document.querySelectorAll('[role="dialog"]').length;
const leave = (field: string) =>
  act(async () => {
    const control = document.querySelector<HTMLElement>(`[data-check-field="${field}"] :is(input, textarea, button)`)!;
    control.focus();
    control.blur();
  });

let scrolls = 0;
beforeEach(() => {
  server = postServer();
  save.mockClear();
  window.localStorage.clear();
  scrolls = 0;
  window.HTMLElement.prototype.scrollIntoView = () => void scrolls++;
});
afterEach(dom.unmount);
afterAll(async () => {
  mock.restore();
  mock.module("next/navigation", () => navigation);
  await dom.restore();
});

describe("clicking a check", () => {
  test.each([
    ["Pick a cover image.", "Details", "Choose"],
    ["Add at least one author.", "Details", "Add authors"],
    ["Set a difficulty", "Guide", "Difficulty"],
    ["Shorten prerequisite 2", "Guide", "Prerequisite 2"],
    ["Add a title.", "Checks", "Title"],
    ["Add at least one.", "Checks", "Add section"],
  ])("%s opens %s and goes to %s", async (words, tab, control) => {
    await open("guide", { prerequisites: ["OBS", "x".repeat(201)] });
    await openTab("Checks");
    await clickCheck(words);
    expect(tabOf(tab).getAttribute("aria-selected")).toBe("true");
    expect(focused()).toBe(control);
  });

  test("unfolds the section and puts the cursor in the text, once", async () => {
    const link = paragraph(text("See "), text("this", "https://site.test"));
    const list = { type: "bulletList", content: [{ type: "listItem", content: [paragraph(text("One")), link] }] };
    await open("guide", { ...COMPLETE, sections: [section(1, "One", paragraph(text("Hi"))), section(2, "Two", list)] });
    await dom.click("Fold section 2");
    await openTab("Checks");
    await clickCheck("Section 2");
    expect(document.querySelectorAll("[data-folded]").length).toBe(0);
    expect([inText(2), editorAt(2).isActive("link")]).toEqual([true, true]);
    expect(scrolls).toBe(1);

    // The checks run again while the writer goes on somewhere else.
    await act(async () => void editorAt(1).chain().focus().insertContentAt(1, "Here — ").run());
    await settle();
    expect(checkOf("em dash")).toBeDefined();
    expect([scrolls, inText(1)]).toEqual([1, true]);
  });

  test("goes to a table and to the title of a section", async () => {
    await open("guide", { ...COMPLETE, sections: [section(1, "One", paragraph(text("Hi")), table("tableCell")), section(2, "")] });
    await openTab("Checks");
    await clickCheck("header row");
    expect([inText(1), editorAt(1).isActive("table")]).toEqual([true, true]);
    await clickCheck("Section 2 needs a title.");
    expect(focused()).toBe("Section 2 title");
  });

  test("opens the alt text of an image without one", async () => {
    await open("blog", { ...COMPLETE, body: { type: "doc", content: [paragraph(text("Hi")), image] } });
    await openTab("Checks");
    await clickCheck("alt text");
    expect(document.activeElement?.tagName).toBe("TEXTAREA");
    expect(focused()).toBe("Alt text");
  });

  test("goes to the first empty field of a download block, or to the text it is missing from", async () => {
    await open("challenge", { ...COMPLETE, body: { type: "doc", content: [paragraph(text("Hi"))] } });
    await openTab("Checks");
    await clickCheck("Download block");
    expect(inText(0)).toBe(true);
    await act(async () => void editorAt(0).commands.insertContentAt(4, { type: "challengeDownload", attrs: { releaseSlug: "lava" } }));
    await clickCheck("Download block");
    expect(focused()).toBe("Minecraft version");
  });

  test("goes to the top of the section when the place is gone", async () => {
    const bad = paragraph(text("this", "https://site.test"));
    await open("guide", { ...COMPLETE, body: { type: "doc", content: [paragraph(text("Hi")), bad] }, sections: [section(1, "One", paragraph(text("Hi")), bad)] });
    await openTab("Checks");
    for (const [index, where] of [[1, "Section 1 title"], [0, "Intro"]] as const) {
      // In one go, so the list is still the old one.
      await act(async () => {
        const check = [...document.querySelectorAll<HTMLElement>("[data-check-jump]")].find(
          (one) => one.textContent!.includes('"this"') && one.textContent!.startsWith("Section") === (index === 1),
        )!;
        editorAt(index).commands.setContent("<p>Other</p>", { emitUpdate: false });
        check.click();
      });
      expect(focused()).toBe(where);
    }
  });

  test("works in a post that can't be edited, and changes nothing", async () => {
    const body = { type: "doc" as const, content: [paragraph(text("Hi")), image] };
    await open("blog", { ...COMPLETE, authorIds: [], body }, { inTrash: true });
    await openTab("Checks");
    await clickCheck("alt text");
    expect(inText(0)).toBe(true);
    await clickCheck("author");
    expect(document.activeElement?.getAttribute("data-check-field")).toBe("authorIds");
    expect(editorAt(0).getJSON().content).toHaveLength(2);
    expect(save).not.toHaveBeenCalled();
  });

  test("shows the settings in front of the preview, which stays as it is", async () => {
    const preview = spyOn(await import("@/actions/cms/preview"), "createEditorPreviewLinkAction").mockImplementation(
      async () => ({ error: null, url: "https://site.test/preview/token", id: "link" }),
    );
    // What is hidden has no box in a browser.
    const boxes = spyOn(window.HTMLElement.prototype, "getClientRects").mockImplementation(function (this: HTMLElement) {
      return (this.closest(".hidden") ? [] : [{}]) as never;
    });
    const setBeside = mock();
    await open("guide", { ...COMPLETE, authorIds: [] }, { beside: true, setBeside });
    const page = document.querySelector("iframe");
    const side = (state: string) =>
      document.querySelector<HTMLElement>(`[aria-label="What's next to the text"] [aria-checked="${state}"]`)!;
    expect(side("true").textContent).toBe("Preview");
    await dom.click("Publish");
    await clickCheck("Add at least one author.");
    expect(side("true").textContent).toBe("Settings");
    expect(focused()).toBe("Add authors");
    await act(async () => side("false").click());
    expect(side("true").textContent).toBe("Preview");
    // Its own page: not loaded again, and no other link.
    expect(document.querySelector("iframe") === page && page !== null).toBe(true);
    expect(preview).toHaveBeenCalledTimes(1);
    expect(setBeside.mock.calls).toEqual([[true]]);
    boxes.mockRestore();
  });

  test("closes the publish dialog first", async () => {
    await open("guide", { ...COMPLETE, excerpt: "", sections: [section(1, "One")] });
    await dom.click("Publish");
    expect(dialogs()).toBe(1);
    await clickCheck("Write an excerpt");
    expect(dialogs()).toBe(0);
    expect(focused()).toBe("Excerpt");
  });
});

describe("the error under a field", () => {
  test("only shows after leaving that field", async () => {
    await open("blog", {});
    expect(document.querySelectorAll('[aria-invalid="true"], [id$="-error"]').length).toBe(0);
    await leave("excerpt");
    expect(errorOf("excerpt")).toStartWith("Write an excerpt");
    const excerpt = document.querySelector('[data-check-field="excerpt"] textarea')!;
    expect(excerpt.getAttribute("aria-invalid")).toBe("true");
    expect(excerpt.getAttribute("aria-describedby")).toContain(document.querySelector('[data-check-field="excerpt"] [id$="-error"]')!.id);
    expect(document.querySelectorAll('[id$="-error"]').length).toBe(1);
  });

  test("shows after leaving it for another tab", async () => {
    await open("blog", {});
    document.querySelector<HTMLElement>('[data-check-field="excerpt"] textarea')!.focus();
    await openTab("Checks");
    await openTab("Details");
    expect(errorOf("excerpt")).toStartWith("Write an excerpt");
  });

  test("shows everywhere after trying to publish, and goes once it is fixed", async () => {
    await open("guide", { sections: [section(1, "")] });
    await dom.click("Publish");
    await dom.click("Close");
    await settle();
    expect(["title", "slug", "excerpt", "coverAssetId", "authorIds"].filter((field) => !errorOf(field))).toEqual([]);
    expect(dom.text()).toContain("Section 1 needs a title.");
    // Only worth a look, so no error.
    expect(errorOf("categoryIds")).toBeUndefined();
    await act(async () => void editorAt(0).commands.insertContent("Hi"));
    expect(errorOf("title")).toBe("Add a title.");
  });

  test("stays away in a post that can't be edited", async () => {
    await open("blog", {}, { inTrash: true });
    await leave("excerpt");
    expect(errorOf("excerpt")).toBeUndefined();
  });

  test("doesn't repeat what the counter says while typing", async () => {
    await open("blog", { ...COMPLETE, excerpt: "x".repeat(401) });
    await leave("excerpt");
    expect(errorOf("excerpt")).toBeUndefined();
    expect(dom.text().match(/401 of/g)).toHaveLength(1);
  });
});

describe("the marks in the margin", () => {
  /** Each marked block: how bad it is and its text. */
  const marks = (index = 0) =>
    [...editorAt(index).view.dom.querySelectorAll("[data-check-mark]")].map(
      (one) => `${one.getAttribute("data-check-mark")} ${one.querySelector("img") ? "image" : one.textContent}`,
    );
  const vague = paragraph(text("See "), text("this", "https://site.test"));

  const clear = paragraph(text("See "), text("the OBS site", "https://site.test"));

  test("are on the blocks the checks are about, in lists and tables too", async () => {
    const list = { type: "bulletList", content: [{ type: "listItem", content: [paragraph(text("One")), vague] }] };
    await open("guide", {
      ...COMPLETE,
      body: { type: "doc", content: [vague, list] },
      sections: [section(1, "One", table("tableCell"), image), section(2, "Two", clear)],
    });
    await settle();
    expect([0, 1, 2].map(marks)).toEqual([["warning See this", "warning See this"], ["warning ab", "error image"], []]);
  });

  test("move along with their block, and go when it is fixed", async () => {
    await open("blog", { ...COMPLETE, body: { type: "doc", content: [paragraph(text("Fine")), image, vague] } });
    await settle();
    const set = (pos: number, name: string, value: unknown) =>
      act(async () => void editorAt(0).commands.command(({ tr }) => !!tr.setNodeMarkup(pos, null, { ...tr.doc.nodeAt(pos)!.attrs, [name]: value })));
    // In the same go, before the checks ran again.
    await act(async () => {
      editorAt(0).commands.insertContentAt(0, { type: "paragraph", content: [{ type: "text", text: "New" }] });
      expect(marks()).toEqual(["error image", "warning See this"]);
    });
    let pos = 0;
    editorAt(0).state.doc.descendants((node, at) => void (node.type.name === "image" && (pos = at)));
    await set(pos, "size", 50);
    await settle();
    expect(marks()).toEqual(["error image", "warning See this"]);
    await set(pos, "alt", "A cat");
    await settle();
    expect(marks()).toEqual(["warning See this"]);
    expect(JSON.stringify(editorAt(0).getJSON())).not.toContain("check-mark");
  });

  test("show in a post that can't be edited, and count as no change", async () => {
    await open("blog", { ...COMPLETE, body: { type: "doc", content: [vague] } }, { inTrash: true });
    await settle();
    expect(marks()).toEqual(["warning See this"]);
    expect(save).not.toHaveBeenCalled();
  });
});

test("a tab says that something on it needs fixing", async () => {
  await open("guide", { ...COMPLETE, authorIds: [], sections: [section(1, "One")] });
  expect(["Details", "SEO", "Guide"].map((name) => tabOf(name).textContent)).toEqual(["Details, needs fixing", "SEO", "Guide"]);
});
