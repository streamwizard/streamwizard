import { afterAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { Editor } from "@tiptap/core";
import { toast, type ExternalToast } from "sonner";
import type { DocNode } from "@repo/cms";
import { installDom } from "@/lib/test-dom";
import { cmsExtensions } from "./extensions";
import { Paste } from "./paste";

// planPaste decides what a paste is (lib/cms/editor/paste-plan.test.ts). This
// checks that the editor does what the plan says, and what the writer is told.

const dom = await installDom();
afterAll(() => dom.restore());

let told: { message: string; options?: ExternalToast }[] = [];
const tell = (message: unknown, options?: ExternalToast) => {
  told.push({ message: String(message), options });
  return told.length;
};
spyOn(toast, "message").mockImplementation(tell);
spyOn(toast, "warning").mockImplementation(tell);
spyOn(toast, "dismiss").mockImplementation((id) => {
  if (typeof id === "number") told[id - 1] = { message: "gone" };
  return id ?? 0;
});

let images: { names: string[]; refused: string[]; pos: number }[] = [];
beforeEach(() => {
  told = [];
  images = [];
});

const PNG = new File(["x"], "image.png", { type: "image/png" });
const YOUTUBE = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";

/** An editor with one paragraph, and the caret at its end. */
function open(text: string) {
  const editor = new Editor({
    element: document.createElement("div"),
    extensions: [
      ...cmsExtensions(""),
      Paste.configure({
        onImages: (files, refused, pos) => images.push({ names: files.map((file) => file.name), refused, pos }),
      }),
    ],
    content: { type: "doc", content: [{ type: "paragraph", content: text ? [{ type: "text", text }] : [] }] },
  });
  editor.commands.setTextSelection(text.length + 1);
  /** Whether the browser is kept from doing something with it itself. */
  const paste = (data: Record<string, string>, files: File[] = []) => {
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.assign(event, { clipboardData: { files, getData: (type: string) => data[type] ?? "" } });
    editor.view.dom.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const blocks = () =>
    (editor.getJSON().content as DocNode[]).map((node) => [node.type, editor.schema.nodeFromJSON(node).textContent]);
  return { editor, paste, blocks };
}

/** Presses the button in the last message. */
const press = (label: string) => {
  const action = told.at(-1)?.options?.action as { label: string; onClick: (event: never) => void };
  expect(action.label).toBe(label);
  action.onClick({} as never);
};

describe("pasting", () => {
  test("the text from Word stays, and no upload opens for its picture", () => {
    const { paste, blocks } = open("");
    paste({ "text/html": "<p class=MsoNormal>One</p><p class=MsoNormal>Two</p>", "text/plain": "One\r\nTwo" }, [PNG]);
    expect(blocks().slice(0, 2)).toEqual([["paragraph", "One"], ["paragraph", "Two"]]);
    expect(images).toEqual([]);
  });

  test("all images go to the dialog, and the files that can't", () => {
    const { paste } = open("Text");
    const files = [PNG, new File(["x"], "b.jpg", { type: "image/jpeg" }), new File(["x"], "c.heic", { type: "image/heic" })];
    expect(paste({ "text/html": '<img src="https://x.test/a.png">' }, files)).toBe(true);
    expect(images).toEqual([
      { names: ["image.png", "b.jpg"], refused: ["c.heic can't be added. Save it as JPG first."], pos: 5 },
    ]);
    // The picture is here: nothing was left behind.
    expect(told).toEqual([]);
  });

  test("an address links the selected words instead of replacing them", () => {
    const { editor, paste } = open("See OBS");
    editor.commands.setTextSelection({ from: 5, to: 8 });
    paste({ "text/html": '<a href="https://obsproject.com/">Download | OBS</a>', "text/plain": "https://obsproject.com/" });
    expect(editor.getText()).toBe("See OBS");
    expect(editor.getAttributes("link").href).toBe("https://obsproject.com/");
  });

  test("a video address on an empty line becomes the video, and Keep as link turns it back", () => {
    const { editor, paste, blocks } = open("");
    paste({ "text/plain": YOUTUBE });
    editor.commands.insertContent("Below");
    expect(blocks()).toEqual([["embed", ""], ["paragraph", "Below"]]);
    press("Keep as link");
    expect(blocks()).toEqual([["paragraph", YOUTUBE], ["paragraph", "Below"]]);
  });

  test("Markdown becomes headings and lists, and Keep as text takes only that back", () => {
    const { editor, paste, blocks } = open("");
    editor.commands.insertContent("Before");
    paste({ "text/plain": "\n\n## Setup\n\n- one\n- two" });
    expect(blocks().map(([type]) => type)).toContain("bulletList");
    press("Keep as text");
    expect(blocks().map(([, text]) => text)).toEqual(["Before", "## Setup", "- one", "- two"]);
  });

  test("the offer to keep it as text goes away with the next edit", () => {
    const { editor, paste } = open("");
    paste({ "text/plain": "## Setup" });
    expect(told).toHaveLength(1);
    editor.commands.insertContent("!");
    expect(told).toEqual([{ message: "gone" }]);
  });

  test("says when images in the text didn't come along", () => {
    const { paste } = open("");
    paste({ "text/html": '<p>Hi <img src="https://x.test/a.png"></p>', "text/plain": "Hi" });
    paste({ "text/plain": "## Setup\n\n![Shot](https://x.test/a.png)" });
    expect(told.map((one) => one.message)).toEqual([
      "One image didn't come along: images live in the media library.",
      "Formatted from Markdown.",
      "One image didn't come along: images live in the media library.",
    ]);
  });
});
