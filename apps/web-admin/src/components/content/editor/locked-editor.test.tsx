import { afterAll, afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { act } from "react";
import type { Editor } from "@tiptap/react";
import { toast } from "sonner";
import { defaultQuickStartSteps, EMPTY_CHALLENGE_DOWNLOAD, type DocNode } from "@repo/cms";
import type { ContentEditorProps } from "@/components/content/editor/content-editor";
import { emptyDraft, type ContentDraft, type ContentType } from "@/lib/cms/draft";
import { compareContent } from "@/lib/cms/revisions/compare-content";
import { installDom } from "@/lib/test-dom";
import { table } from "./test-editor";

// The whole editor of a post that can't be edited: every control it shows is
// off, or named here as one that changes nothing. A new control that writes to
// the post and isn't one of ./lockable fails these tests.

const dom = await installDom();
const POST = "11111111-1111-4111-8111-111111111111";

const realNavigation = await import("next/navigation");
let refreshes = 0;
const router = { refresh: () => void refreshes++, push: () => {}, replace: () => {} };
mock.module("next/navigation", () => ({ ...realNavigation, useRouter: () => router }));

const { BUSY, postServer } = await import("@/lib/cms/editor/__fixtures__/post-server");
const contentActions = await import("@/actions/cms/content");
let server = postServer();
const save = spyOn(contentActions, "saveDraftAction").mockImplementation(async (request) => server.save(request));
const untrash = spyOn(contentActions, "untrashContentAction").mockImplementation(async () => {
  server.untrash();
  return { error: null };
});
const proposals = await import("@/actions/cms/proposals");
const loadProposal = spyOn(proposals, "showProposalAction").mockImplementation(async () => ({
  error: null,
  proposal: {
    contentVersion: 1,
    guide: false,
    older: false,
    clashes: [],
    canKeep: true,
    diff: compareContent(emptyDraft(), { ...emptyDraft(), title: "Clearer" }),
    names: {},
    images: {},
  },
}));
const takeProposal = spyOn(proposals, "takeProposalAction");
for (const kind of ["success", "error", "message"] as const) spyOn(toast, kind).mockImplementation(() => 1);

const localDraft = await import("@/lib/cms/editor/local-draft");
const { readLocalDrafts } = localDraft;
const { stubEditorLookups } = await import("@/lib/cms/editor/__fixtures__/editor-lookups");
stubEditorLookups();
const { ContentEditor } = await import("./content-editor");

const paragraph = (text: string): DocNode => ({ type: "paragraph", content: [{ type: "text", text }] });
const image: DocNode = {
  type: "image",
  attrs: { assetId: "22222222-2222-4222-8222-222222222222", alt: "A cat", src: "https://cdn.test/a.png", caption: "Cat" },
};
const RICH = [
  paragraph("Some text"),
  image,
  { type: "callout", attrs: { variant: "tip" }, content: [paragraph("Careful")] },
  { type: "embed", attrs: { provider: "youtube", id: "dQw4w9WgXcQ" } },
  table("tableCell"),
];
const CHALLENGE = [
  paragraph("Some text"),
  { type: "challengeDownload", attrs: { ...EMPTY_CHALLENGE_DOWNLOAD } },
  { type: "challengeQuickStart", attrs: { steps: defaultQuickStartSteps("fabric") } },
  { type: "challengeCommands", attrs: { commands: [{ command: "/start", description: "Starts." }] } },
  { type: "challengeSettings", attrs: { settings: [{ category: "game", name: "time", default: "10", description: "Minutes.", config_key: "" }] } },
];
const id = (n: number) => `33333333-3333-4333-8333-33333333333${n}`;
const DRAFT: ContentDraft = {
  ...emptyDraft(),
  title: "A post",
  slug: "another-address",
  coverAssetId: id(1),
  ogAssetId: id(1),
  authorIds: [id(2)],
  categoryIds: [id(3)],
  tagIds: [id(4)],
  relatedIds: [id(5)],
  body: { type: "doc", content: RICH as never },
};
const PROPOSAL = { id: id(7), agent: "Claude", owner: null, note: "", createdAt: "2026-12-22T10:00:00Z" };
const options = {
  authors: [{ id: id(2), label: "Sam" }],
  categories: [{ id: id(3), label: "OBS" }, { id: id(6), label: "IRL" }],
  tags: [{ id: id(4), label: "clips" }],
  related: [{ id: id(5), label: "Another post" }],
} as unknown as ContentEditorProps["options"];

let props: Partial<ContentEditorProps> = {};
const show = (type: ContentType, change: Partial<ContentEditorProps> = {}) => {
  props = { ...props, ...change };
  return dom.render(
    <ContentEditor
      {...({
        id: POST,
        type,
        status: "draft",
        ...server.page(),
        initial: DRAFT,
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
        options,
        images: { [id(1)]: { url: "https://cdn.test/a.png", alt: "", decorative: false, mimeType: "image/png", focus: { x: 50, y: 50 } } },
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
        proposals: [PROPOSAL],
        ...props,
      } as unknown as ContentEditorProps)}
    />,
  );
};
const OPEN: Record<ContentType, Partial<ContentDraft>> = {
  blog: {},
  guide: {
    difficulty: "beginner",
    prerequisites: ["OBS"],
    sections: [1, 2].map((n) => ({ id: id(n), title: `Part ${n}`, anchor: `part-${n}`, body: { type: "doc", content: RICH as never } })),
  },
  challenge: { body: { type: "doc", content: CHALLENGE as never } },
};
const open = (type: ContentType, change: Partial<ContentEditorProps> = {}) =>
  show(type, { initial: { ...DRAFT, ...OPEN[type] }, ...change });

const texts = () => [...document.querySelectorAll(".ProseMirror")].map((one) => (one as never as { editor: Editor }).editor);
const nameOf = (one: Element) =>
  (
    one.getAttribute("aria-label") ||
    (one.id && document.querySelector(`label[for="${one.id}"]`)?.textContent) ||
    one.textContent ||
    one.outerHTML
  ).trim();
/** Everything that takes a click or a key press now. */
const working = () =>
  [...document.querySelectorAll<HTMLInputElement>("button, input, textarea, select, [contenteditable=true]")]
    // A check only takes you to what it is about.
    .filter((one) => !one.matches(":disabled, fieldset:disabled *, [data-check-jump]") && !one.readOnly && one.type !== "file")
    .map(nameOf);
/** What works on every tab of the side panel. */
const workingEverywhere = async () => {
  const found = new Set(working());
  for (const tab of [...document.querySelectorAll('[role="tab"]')]) {
    await act(async () => void tab.dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true, button: 0 })));
    working().forEach((name) => found.add(name));
  }
  return [...found];
};
// Not the element: printing one when a test fails takes half a minute.
const dialog = () => document.querySelector('[role="dialog"]') !== null;
const banner = () => document.querySelector("[data-edit-lock]");
const banners = () => document.querySelectorAll('[role="alert"]').length;
const pause = (ms: number) => act(async () => void (await new Promise((resolve) => setTimeout(resolve, ms))));
const press = (key: string) =>
  act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key, ctrlKey: true, bubbles: true })));

beforeEach(() => {
  server = postServer();
  props = {};
  refreshes = 0;
  save.mockClear();
  untrash.mockClear();
  loadProposal.mockClear();
  takeProposal.mockClear();
  window.localStorage.clear();
});
afterEach(dom.unmount);
afterAll(async () => {
  mock.restore();
  await dom.restore();
});

/** Controls that stay on: they only show or fold something, or talk about the post. */
const HARMLESS = [
  /^(Comments|Preview|Settings|Preview next to the editor|More actions|Focus mode)$/,
  /^(Restore|Reload)$/,
  // Not of a post in the trash: sharing ends there.
  /^Share a preview link$/,
  /^(Fold all|(Fold|Actions for) section \d)$/,
  /can go live|^Ready to publish/,
  /^(Outline|Details|SEO|Guide|Checks\d*)(, needs fixing)?$/,
  /^Part \d$/,
  // The lookup of the post's links.
  /^Try again$/,
];
const changing = async () => (await workingEverywhere()).filter((name) => !HARMLESS.some((one) => one.test(name)));

describe.each(["trash", "newer"] as const)("a post that is read-only (%s)", (reason) => {
  const locked = reason === "trash" ? { inTrash: true } : { futureBody: true };

  test.each(["blog", "guide", "challenge"] as const)("has no control that changes a %s", async (type) => {
    await open(type, locked);
    expect(await changing()).toEqual([]);
    expect(texts().map((one) => one.isEditable)).toEqual(texts().map(() => false));
    expect(texts().length).toBeGreaterThan(0);
    expect(dom.button("Share a preview link").disabled).toBe(reason === "trash");
  });

  test("still shows all of its text, to select and copy", async () => {
    await open("guide", locked);
    const fields = [...document.querySelectorAll<HTMLInputElement>("input:not([type=file]), textarea")];
    expect(fields.length).toBeGreaterThan(3);
    // A disabled field can't be selected in every browser.
    expect(fields.filter((one) => one.matches(":disabled")).map(nameOf)).toEqual([]);
    expect(texts().map((one) => one.getText().includes("Some text"))).toEqual([true, true, true]);
  });

  test("ignores shortcuts and whatever still reaches the text", async () => {
    await open("guide", locked);
    const before = texts().map((one) => JSON.stringify(one.getJSON()));
    for (const key of ["s", "h", "f"]) await press(key);
    await act(async () => {
      for (const one of texts()) {
        one.commands.insertContent("more");
        one.commands.clearContent(true);
        one.commands.undo();
        one.view.dispatch(one.state.tr.insertText("typed", 1));
        one.view.pasteText("pasted");
      }
    });
    await dom.unmount();
    expect(before).toHaveLength(3);
    expect(save).not.toHaveBeenCalled();
    expect(readLocalDrafts(POST)).toEqual([]);
  });

  test("changes nothing on screen either", async () => {
    await open("blog", locked);
    const [body] = texts();
    const before = body!.getJSON();
    await act(async () => {
      body!.commands.setContent("<p>other</p>");
      body!.view.dispatch(body!.state.tr.insertText("typed", 1));
      body!.view.pasteText("pasted");
    });
    expect(body!.getJSON()).toEqual(before);
    await press("h");
    expect(dialog()).toBe(false);
  });
});

test.each(["blog", "guide", "challenge"] as const)("a %s that can be edited has those controls", async (type) => {
  await open(type);
  const found = await changing();
  expect(found.length).toBeGreaterThan(20);
  expect(found).toContain("1 proposed change");
  expect(found).toContain("Block actions");
  expect(banner()).toBeNull();
});

describe("the banner", () => {
  test("names one reason, the trash first", async () => {
    await open("blog", { inTrash: true, futureBody: true });
    expect(banner()!.textContent).toContain("This post is in the trash.");
    expect([banners(), dom.button("Restore").disabled]).toEqual([1, false]);
    await show("blog", { inTrash: false });
    expect(banner()!.textContent).toContain("This post was made with a newer version of the editor.");
    expect([banners(), dom.button("Reload").disabled]).toEqual([1, false]);
  });

  test("says when text can't come back by itself", async () => {
    await open("blog");
    await act(async () => void texts()[0]!.commands.insertContentAt(1, "Mine. "));
    const full = spyOn(localDraft, "writeLocalDraft").mockImplementation(() => false);
    await show("blog", { inTrash: true });
    full.mockRestore();
    expect(banner()!.textContent).toContain("copy them before you go on");
  });
});

describe("a post that goes to the trash while someone types", () => {
  const typeAndSave = async (text: string) => {
    await act(async () => void texts()[0]!.commands.insertContentAt(1, text));
    await press("s");
    await pause(20);
  };
  const body = () => JSON.stringify(server.draft().body);

  test("stops at the next save, keeps the text, and saves it once it is restored", async () => {
    await open("blog");
    server.trash();
    await typeAndSave("Mine. ");
    expect(banner()!.textContent).toContain("Your last changes are kept in this browser.");
    expect(refreshes).toBe(1);
    expect(texts()[0]!.isEditable).toBe(false);
    expect(texts()[0]!.getText()).toContain("Mine. Some text");
    expect(JSON.stringify(readLocalDrafts(POST)[0]!.stored.draft.body)).toContain("Mine. ");
    await show("blog", server.page());

    await dom.click("Restore");
    expect([untrash.mock.calls.length, refreshes]).toEqual([1, 2]);
    await show("blog", server.page());
    await pause(20);
    expect(banner()).toBeNull();
    expect(texts()[0]!.isEditable).toBe(true);
    expect(body()).toContain("Mine. ");
    expect(readLocalDrafts(POST)).toEqual([]);
    // The next time there is nothing unsaved.
    await show("blog", { inTrash: true });
    expect(banner()!.textContent).not.toContain("Your last changes");
  });

  test("offers it after a reload too, once the post is back", async () => {
    await open("blog");
    server.trash();
    await typeAndSave("Mine. ");
    await dom.unmount();
    await show("blog", server.page());
    expect(banner()!.textContent).toContain("Your last changes are kept in this browser.");
    expect(dom.text()).not.toContain("Pick up where you left off?");
    server.untrash();
    await show("blog", server.page());
    expect(dom.text()).toContain("Pick up where you left off?");
    await dom.click("Restore my changes");
    await press("s");
    await pause(20);
    expect(body()).toContain("Mine. ");
  });

  test("closes a dialog that was about to put something in the text", async () => {
    await open("blog");
    await dom.click("Link");
    expect(dialog()).toBe(true);
    await show("blog", { inTrash: true });
    expect(dialog()).toBe(false);
  });

  test("closes the image picker of the details", async () => {
    await open("blog");
    const details = [...document.querySelectorAll('[role="tab"]')].find((one) => one.textContent!.startsWith("Details"))!;
    await act(async () => void details.dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true, button: 0 })));
    await dom.click("Change");
    expect(dialog()).toBe(true);
    await show("blog", { inTrash: true });
    expect(dialog()).toBe(false);
  });

  test("closes a proposed change, so it can't be taken over", async () => {
    await open("blog");
    await dom.click("1 proposed change");
    await pause(20);
    expect(loadProposal).toHaveBeenCalledTimes(1);
    expect(dom.button("Take over").disabled).toBe(false);
    await show("blog", { inTrash: true });
    expect(dialog()).toBe(false);
    expect(dom.button("1 proposed change").disabled).toBe(true);
    expect(takeProposal).not.toHaveBeenCalled();
  });

  test("takes away the bars beside a table and an image", async () => {
    await open("blog");
    const [body] = texts();
    const bars = () => [...document.querySelectorAll("[data-floating-bar]")].map((one) => one.getAttribute("aria-label"));
    for (const [type, bar] of [["tableCell", "Table"], ["image", "Image"]] as const) {
      await show("blog", { inTrash: false });
      await act(async () => {
        body!.state.doc.descendants((node, pos) => {
          if (node.type.name !== type) return;
          if (type === "image") body!.commands.setNodeSelection(pos);
          else body!.commands.setTextSelection(pos + 2);
        });
        body!.view.focus();
      });
      await pause(20);
      expect(bars()).toEqual([bar]);
      await show("blog", { inTrash: true });
      expect(bars()).toEqual([]);
    }
  });

  test("a menu that was open moves, copies and deletes no block anymore", async () => {
    await open("blog");
    const [body] = texts();
    const before = body!.getJSON();
    await act(async () => void dom.button("Block actions").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    const count = (items: string) => document.querySelectorAll(`[role="menuitem"]${items}`).length;
    expect([count(""), count(":not([data-disabled])")]).toEqual([4, 3]);
    await show("blog", { inTrash: true });
    expect([count(""), count(":not([data-disabled])")]).toEqual([4, 0]);
    // Nor do the keys, or anything else that asks for it.
    const { runBlockAction } = await import("./blocks/block-actions");
    await act(async () => {
      for (const keys of [{ key: "ArrowDown", altKey: true, shiftKey: true }, { key: "d", ctrlKey: true }, { key: "Backspace", altKey: true, shiftKey: true }])
        body!.view.dom.dispatchEvent(new KeyboardEvent("keydown", { ...keys, bubbles: true, cancelable: true }));
      for (const action of ["moveDown", "duplicate", "delete"] as const) runBlockAction(body!, action, 0);
    });
    await pause(60);
    expect(body!.getJSON()).toEqual(before);
    // And nobody hears that it did.
    expect(dom.text()).not.toMatch(/moved|duplicated|deleted/);
  });

  test("closes find and replace", async () => {
    await open("blog");
    await press("h");
    expect(dialog()).toBe(true);
    await show("blog", { inTrash: true });
    expect(dialog()).toBe(false);
  });
});

test("a server that is busy or out of reach locks nothing", async () => {
  await open("blog");
  for (const answer of [
    async () => Promise.reject(new TypeError("Failed to fetch")),
    async () => ({ ...BUSY }),
  ]) {
    save.mockImplementationOnce(answer as never);
    await act(async () => void texts()[0]!.commands.insertContentAt(1, "Mine. "));
    await press("s");
    await pause(20);
    expect([banner(), texts()[0]!.isEditable]).toEqual([null, true]);
  }
});
