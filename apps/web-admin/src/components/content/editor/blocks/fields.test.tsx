import { afterAll, afterEach, describe, expect, mock, test } from "bun:test";
import { act } from "react";
import type { DocNode } from "@repo/cms";
import { testEditor } from "@/components/content/editor/test-editor";
import { stubEditorLookups } from "@/lib/cms/editor/__fixtures__/editor-lookups";
import { installDom } from "@/lib/test-dom";

// The text fields inside blocks, in the real editor: it tells a block about
// its new values a moment after a key press, which the fields have to bridge.

const dom = await installDom();
stubEditorLookups();
const { editor, open } = await testEditor(dom);

afterEach(dom.unmount);
afterAll(async () => {
  mock.restore();
  await dom.restore();
});

const image: DocNode = {
  type: "image",
  attrs: { assetId: "aaaaaaaa-0000-4000-8000-000000000001", src: "https://cdn.test/a.png", alt: "A cat", caption: "Hello world" },
};
const commands: DocNode = {
  type: "challengeCommands",
  attrs: { commands: [{ command: "/start", description: "Starts the run" }] },
};
const steps: DocNode = { type: "challengeQuickStart", attrs: { steps: [{ title: "Get the jar", body: "Download it" }] } };
const download: DocNode = {
  type: "challengeDownload",
  attrs: { releaseSlug: "lava-rises", loader: "paper", minecraftVersion: "1.21.4", links: {} },
};

type Field = HTMLInputElement | HTMLTextAreaElement;
const fields = () => [...document.querySelectorAll<Field>("input, textarea")];
const field = (value: string) => {
  const found = fields().find((one) => one.value === value);
  if (!found) throw new Error(`no field with "${value}" in: ${fields().map((one) => one.value).join(" | ")}`);
  return found;
};
const change = (input: Field, value: string, caret: number) =>
  act(async () => {
    // As the browser does it: React must not see it as its own change.
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!.call(input, value);
    input.setSelectionRange(caret, caret);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
/** Types where the caret is, one key at a time. */
const type = async (input: Field, keys: string) => {
  for (const key of keys) {
    const at = input.selectionStart!;
    await change(input, input.value.slice(0, at) + key + input.value.slice(at), at + 1);
  }
};
const select = (name: string) =>
  act(async () => {
    editor().state.doc.descendants((node, pos) => {
      if (node.type.name === name) editor().commands.setNodeSelection(pos);
    });
  });
const stored = () => JSON.stringify(editor().getJSON());

describe("typing in the middle of what is there", () => {
  test.each([
    ["a caption", image, "Hello world", "Helabclo world"],
    ["a command's description", commands, "Starts the run", "Staabcrts the run"],
    ["a step's title", steps, "Get the jar", "Getabc the jar"],
    ["a step's text", steps, "Download it", "Dowabcnload it"],
    ["a field that is checked", download, "lava-rises", "lavabca-rises"],
  ])("%s", async (_, node, before, after) => {
    await open([node], undefined, "challenge");
    const input = field(before);
    input.setSelectionRange(3, 3);
    await type(input, "abc");
    expect([input.value, input.selectionStart]).toEqual([after, 6]);
    expect(stored()).toContain(`"${after}"`);
  });

  test("an alt text", async () => {
    await open([image]);
    await select("image");
    await dom.click("Alt text");
    const input = field("A cat");
    input.setSelectionRange(1, 1);
    await type(input, "bc");
    expect([input.value, input.selectionStart]).toEqual(["Abc cat", 3]);
    expect(stored()).toContain('"Abc cat"');
  });
});

test("a checked field keeps what was typed, also when the block stores it without the spaces", async () => {
  await open([download], undefined, "challenge");
  const input = field("lava-rises");
  await change(input, " lava-falls", 1);
  expect([input.value, input.selectionStart]).toEqual([" lava-falls", 1]);
  expect(stored()).toContain('"lava-falls"');
});

describe("a value that changes outside its field", () => {
  test("undo and redo show in it, also back to what was typed there", async () => {
    await open([image]);
    const input = field("Hello world");
    input.setSelectionRange(5, 5);
    await type(input, "!");
    await act(async () => void editor().commands.undo());
    expect(input.value).toBe("Hello world");
    await act(async () => void editor().commands.redo());
    expect(input.value).toBe("Hello! world");
  });

  test("replaces what didn't pass a check", async () => {
    await open([download], undefined, "challenge");
    const input = field("lava-rises");
    await change(input, "lava rises!", 11);
    expect(input.value).toBe("lava rises!");
    expect(stored()).toContain('"lava-rises"');
    await act(async () => {
      editor().state.doc.descendants((node, pos) => {
        if (node.type.name === "challengeDownload")
          editor().view.dispatch(editor().state.tr.setNodeAttribute(pos, "releaseSlug", "other"));
      });
    });
    expect(input.value).toBe("other");
  });
});
