import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { act } from "react";
import type { Editor } from "@tiptap/react";
import { toast } from "sonner";
import type { CmsMediaItem } from "@/lib/cms/media/media-items";
import type { ShortcutName } from "@/lib/cms/shortcuts";
import { installDom } from "@/lib/test-dom";

// Every shortcut in the list, pressed the way its text says, in the whole
// editor. Tiptap looks once which computer it is on, when it is first loaded,
// so the Mac's keys are pressed in a run of their own: this file starts it.

const MAC = process.env.TEST_ON_A_MAC === "1";
const dom = await installDom();
Object.defineProperty(navigator, "platform", { value: MAC ? "MacIntel" : "Win32", configurable: true });

const navigation = { ...(await import("next/navigation")) };
mock.module("next/navigation", () => ({ ...navigation, useRouter: () => ({ push() {}, refresh() {} }) }));

const { draftOf, postServer } = await import("@/lib/cms/editor/__fixtures__/post-server");
const content = await import("@/actions/cms/content");
const comments = await import("@/actions/cms/comments");
const links = await import("@/actions/cms/links");
const slugs = await import("@/actions/cms/slug");
const media = await import("@/actions/cms/media");
const { describeShortcut } = await import("@/lib/cms/shortcuts");
const { ContentEditor } = await import("./content-editor");
const { FillAltDialog } = await import("../media/fill-alt-dialog");

let toasts: string[] = [];
let described: unknown[] = [];
let server = postServer();
beforeAll(() => {
  spyOn(toast, "success").mockImplementation((words) => toasts.push(String(words)));
  spyOn(content, "saveDraftAction").mockImplementation(async (request) => server.save(request));
  spyOn(comments, "listContentCommentsAction").mockImplementation(async () => ({ error: null, comments: [] }));
  spyOn(links, "linkedFromAction").mockImplementation(async () => ({ error: null, linked: { live: false, posts: [], pinned: [] } }));
  spyOn(slugs, "checkSlugAction").mockImplementation(async () => ({ error: null, use: null }));
  const image = { id: "a", url: "https://cdn.test/a", fileName: "a", alt: "", decorative: false } as CmsMediaItem;
  spyOn(media, "listImagesWithoutAltAction").mockImplementation(async () => ({ error: null, items: [image], total: 1, nextPage: null }));
  spyOn(media, "updateCmsAssetAction").mockImplementation(async (_id, value) => {
    described.push(value);
    return { error: null };
  });
});
beforeEach(() => {
  toasts = [];
  described = [];
  window.localStorage.clear();
});
afterEach(dom.unmount);
afterAll(async () => {
  mock.restore();
  await dom.restore();
});

const HELD = { Ctrl: "ctrlKey", "⌘": "metaKey", Alt: "altKey", "⌥": "altKey", Shift: "shiftKey", "⇧": "shiftKey" } as const;
const NAMED: Record<string, string> = { "↑": "ArrowUp", "↓": "ArrowDown", "⌫": "Backspace", "↩": "Enter" };
/** What a key types with Option held on a Mac, and with Shift held elsewhere. */
const WITH_OPTION: Record<string, string> = { C: "ç", "0": "º", "2": "™", "3": "£", "4": "¢" };
const WITH_SHIFT: Record<string, string> = { "7": "&", "8": "*" };

/** What a browser sends for the keys in a text like "Ctrl Shift S" or "⇧⌘S". */
function keyPress(text: string): KeyboardEventInit {
  const keys = MAC ? text.match(/[⌘⌥⇧]|[^⌘⌥⇧]+/g)! : text.split(" ");
  const shown = keys.pop()!;
  const held = Object.fromEntries(keys.map((key) => [HELD[key as keyof typeof HELD], true])) as KeyboardEventInit;
  let key = NAMED[shown] ?? shown;
  if (key.length === 1) {
    if (MAC && held.altKey) key = WITH_OPTION[key]!;
    // With Cmd held, Shift changes nothing on a Mac.
    else if (held.shiftKey && !held.metaKey) key = WITH_SHIFT[key] ?? key;
    else key = key.toLowerCase();
  }
  return { ...held, key, keyCode: shown.length === 1 ? shown.charCodeAt(0) : 0, bubbles: true, cancelable: true };
}
const wait = () => new Promise((resolve) => setTimeout(resolve, 20));
const press = (name: ShortcutName) =>
  act(async () => {
    const target = document.activeElement ?? document.body;
    target.dispatchEvent(new KeyboardEvent("keydown", keyPress(describeShortcut(name, MAC).text)));
    await wait();
  });

const editor = () => (document.querySelector(".ProseMirror") as never as { editor: Editor }).editor;
const html = () => editor().getHTML();
const words = () => editor().state.doc.content.content.map((node) => node.textContent).join(" ");
const dialog = () => document.querySelector('[role="dialog"] h2')?.textContent;

const open = async () => {
  const paragraphs = ["one", "two", "three"].map((text) => ({ type: "paragraph", content: [{ type: "text", text }] }));
  const draft = { ...draftOf("A post"), body: { type: "doc" as const, content: paragraphs as never } };
  server = postServer(draft);
  await dom.render(
    <ContentEditor
      {...server.page()}
      id="11111111-1111-4111-8111-111111111111"
      type="blog"
      status="draft"
      initial={draft}
      publishedSlug={null}
      wasPublic={false}
      liveUrl={null}
      publishAt={null}
      publishedAt={null}
      scheduleNotice={null}
      scheduleCheckMs={null}
      futureBody={false}
      draftSavedAt={null}
      review={{ state: "none", reviewedAt: null, outdated: false }}
      stats={null}
      linkedComment={null}
      options={{ authors: [], categories: [], tags: [], related: [] }}
      images={{}}
      linkablePosts={[]}
      siteUrl={null}
      readerCommentsOpen={false}
      beside={false}
      setBeside={() => {}}
      replaceDraft={() => {}}
      replacing={false}
      proposals={[]}
    />,
  );
  // The second paragraph, as a whole.
  await act(async () => {
    editor().commands.setTextSelection({ from: 6, to: 9 });
    editor().view.focus();
    await wait();
  });
};
const run = (command: (commands: Editor["commands"]) => boolean) =>
  act(async () => {
    command(editor().commands);
    await wait();
  });
const change = () => run((commands) => commands.insertContent("x"));
const holds = (part: string) => () => html().includes(part);

/** What has to be true after the press, and not before it. A shortcut that isn't here doesn't compile. */
const DOES: Record<Exclude<ShortcutName, "submit" | "addBlock">, { first?: () => Promise<void>; then: () => boolean }> = {
  save: { then: () => toasts.some((one) => one.startsWith("Version saved")) },
  find: { then: () => dialog() === "Find and replace" },
  undo: { first: change, then: () => words() === "one two three" },
  redo: {
    first: async () => {
      await change();
      await run((commands) => commands.undo());
    },
    then: () => words() === "one x three",
  },
  paragraph: {
    first: () => run((commands) => commands.setHeading({ level: 2 })),
    then: holds("<p>two</p>"),
  },
  h2: { then: () => /<h2[^>]*>two</.test(html()) },
  h3: { then: () => /<h3[^>]*>two</.test(html()) },
  h4: { then: () => /<h4[^>]*>two</.test(html()) },
  bold: { then: holds("<strong>two</strong>") },
  italic: { then: holds("<em>two</em>") },
  strike: { then: holds("<s>two</s>") },
  code: { then: holds("<code>two</code>") },
  bulletList: { then: holds("<ul") },
  orderedList: { then: holds("<ol") },
  blockquote: { then: holds("<blockquote>") },
  codeBlock: { then: holds("<pre>") },
  link: { then: () => /link/i.test(dialog() ?? "") },
  moveUp: { then: () => words() === "two one three" },
  moveDown: { then: () => words() === "one three two" },
  duplicate: { then: () => words() === "one two two three" },
  delete: { then: () => words() === "one three" },
  bars: { then: () => document.activeElement?.closest('[role="toolbar"]') != null },
};

describe(MAC ? "on a Mac" : "on Windows", () => {
  for (const name of Object.keys(DOES) as (keyof typeof DOES)[]) {
    test(`${describeShortcut(name, MAC).text} does ${name}`, async () => {
      const { first, then } = DOES[name];
      await open();
      await first?.();
      expect(then()).toBe(false);
      await press(name);
      expect(then()).toBe(true);
    });
  }

  test(`${describeShortcut("submit", MAC).text} saves an alt text`, async () => {
    await dom.render(<FillAltDialog onClose={() => {}} />);
    await act(async () => document.querySelector<HTMLElement>("[role=checkbox]")!.click());
    await act(async () => document.querySelector("textarea")!.focus());
    await press("submit");
    expect(described).toEqual([{ alt: "", decorative: true }]);
  });

  test("a / in the text offers the blocks", async () => {
    await open();
    const offers = () => document.querySelector('[role="listbox"][aria-label="Add a block"]') !== null;
    expect(offers()).toBe(false);
    await run((commands) => commands.insertContent(describeShortcut("addBlock", MAC).text));
    expect(offers()).toBe(true);
  });

  test("the buttons and the menus say these keys", async () => {
    await open();
    for (const [button, name] of [["Strikethrough", "strike"], ["Find and replace", "find"], ["Undo", "undo"]] as const)
      expect(dom.button(button).getAttribute("aria-keyshortcuts")).toBe(describeShortcut(name, MAC).aria);
    await act(async () => {
      const trigger = dom.button("More actions");
      trigger.focus();
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const { text, spoken } = describeShortcut("save", MAC);
    expect(document.querySelector('[role="menuitem"]')?.textContent).toBe(`Save version ${text}${spoken}`);
  });
});

test.skipIf(MAC)(
  "and all of it on a Mac",
  async () => {
    const mac = Bun.spawn([process.execPath, "test", import.meta.path], {
      cwd: `${import.meta.dir}/../../../..`,
      env: { ...process.env, TEST_ON_A_MAC: "1" },
      stdout: "ignore",
      stderr: "pipe",
    });
    const output = await new Response(mac.stderr).text();
    const code = await mac.exited;
    // It says which key.
    if (code !== 0) console.error(output);
    expect(code).toBe(0);
  },
  // Each key has its own limit in there. This one is for all of them, on a busy machine.
  300_000,
);
