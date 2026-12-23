import { expect, test } from "bun:test";
import { getSchema } from "@tiptap/core";
import { EditorState, type Transaction } from "@tiptap/pm/state";
import type { Editor } from "@tiptap/react";
import { cmsExtensions } from "@/components/content/editor/blocks/extensions";
import { updateLink } from "./update-link";

const schema = getSchema(cmsExtensions(""));
const linked = (text: string, href: string, ...marks: string[]) => ({
  type: "text",
  text,
  marks: [...marks.map((type) => ({ type })), { type: "link", attrs: { href } }],
});

function open(...content: object[]) {
  const doc = schema.nodeFromJSON({ type: "doc", content: [{ type: "paragraph", content }] });
  let state = EditorState.create({ doc });
  const editor = {
    get state() {
      return state;
    },
    view: { dispatch: (tr: Transaction) => void (state = state.apply(tr)) },
  } as unknown as Pick<Editor, "state" | "view">;
  const links = () => {
    const found: [string, string, string[]][] = [];
    state.doc.descendants((node) => {
      const link = node.marks.find((mark) => mark.type.name === "link");
      if (link) found.push([node.text ?? "", link.attrs.href, node.marks.map((mark) => mark.type.name).sort()]);
    });
    return found;
  };
  return { editor, links };
}

test("changes every link to that address, keeps its formatting and leaves the others", () => {
  const { editor, links } = open(
    linked("set up ", "/blog/old"),
    linked("OBS", "/blog/old", "bold"),
    { type: "text", text: " and " },
    linked("mics", "/blog/older"),
  );
  expect(updateLink(editor, "/blog/old", "/blog/new")).toBe(true);
  expect(links()).toEqual([
    ["set up ", "/blog/new", ["link"]],
    ["OBS", "/blog/new", ["bold", "link"]],
    ["mics", "/blog/older", ["link"]],
  ]);
});

test("the new address doesn't keep the post of the old one", () => {
  const link = { type: "link", attrs: { href: "/blog/old", postId: "aaaaaaaa-0000-4000-8000-000000000001" } };
  const { editor } = open({ type: "text", text: "OBS", marks: [link] });
  updateLink(editor, "/blog/old", "/blog/new");
  expect(editor.state.doc.nodeAt(1)!.marks[0]!.attrs).toMatchObject({ href: "/blog/new", postId: null });
});

test("says so when the link is gone", () => {
  const { editor } = open(linked("mics", "/blog/older"));
  expect(updateLink(editor, "/blog/old", "/blog/new")).toBe(false);
});
