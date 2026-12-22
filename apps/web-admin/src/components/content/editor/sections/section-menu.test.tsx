import { afterAll, afterEach, beforeEach, expect, mock, test } from "bun:test";
import { act, useEffect, useRef, useState } from "react";
import { DOMParser } from "@tiptap/pm/model";
import type { Doc } from "@repo/cms";
import type { DraftSection } from "@/lib/cms/draft";
import { isOwnClipboard } from "@/lib/cms/editor/own-clipboard";
import { installDom } from "@/lib/test-dom";

const dom = await installDom();

let undos: (() => void)[] = [];
let dismissed: unknown[] = [];
// The toast itself is a function, so it can't be spied on.
const sonner = { ...(await import("sonner")) };
const shown = Object.assign(
  (_message: string, data: { action: { onClick: () => void } }) => undos.push(data.action.onClick),
  { ...sonner.toast, dismiss: (id: unknown) => dismissed.push(id) },
);
mock.module("sonner", () => ({ ...sonner, toast: shown }));

const { sectionSchema } = await import("@/components/content/editor/blocks/readable");
const { useSectionActions } = await import("@/hooks/use-section-actions");
const { ASK_OVER_WORDS, SectionMenu } = await import("./section-menu");
const { Lockable } = await import("../lockable");
const { sectionClipboard } = await import("./copy-section");

const body: Doc = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Text." }] }] };
const start = (): DraftSection[] => ["a", "b", "c"].map((id) => ({ id, title: id.toUpperCase(), anchor: id, body }));

let sections: DraftSection[] = [];
function List({ words = 10, full = false, readOnly = false }: { words?: number; full?: boolean; readOnly?: boolean }) {
  const root = useRef<HTMLDivElement>(null);
  const [current, setCurrent] = useState(start);
  useEffect(() => {
    sections = current;
  }, [current]);
  const actions = useSectionActions(root, current, setCurrent, ["a", "b", "c"], readOnly);
  return (
    <Lockable locked={readOnly} ref={root}>
      {current.map((section, index) => (
        <div key={section.id} data-section-id={section.id}>
          <input data-outline-section aria-label={`title ${index + 1}`} />
          <SectionMenu
            section={section}
            number={index + 1}
            words={words}
            full={full}
            onAdd={(where) => actions.addNextTo(section.id, where)}
            onDuplicate={() => actions.duplicate(section.id)}
            onDelete={() => actions.remove(section.id)}
          />
        </div>
      ))}
      <button data-add-section>Add section</button>
    </Lockable>
  );
}

const press = (target: Element) =>
  act(async () => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
/** Opens a section's menu with the keyboard and picks an item. */
const choose = async (number: number, name: string) => {
  await press(dom.button(`Actions for section ${number}`));
  const item = [...document.querySelectorAll('[role="menuitem"]')].find((one) => one.textContent === name)!;
  await press(item);
  // The menu hands focus back a tick after it closes.
  await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 5))));
};
const titles = () => sections.map((section) => section.title).join(" ");
const focused = () => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent;

beforeEach(() => {
  undos = [];
  dismissed = [];
});
afterEach(dom.unmount);
afterAll(async () => {
  mock.module("sonner", () => sonner);
  await dom.restore();
});

test("adds above and below, and puts the caret in the new title", async () => {
  await dom.render(<List />);
  await choose(2, "Add above");
  expect([titles(), focused()]).toEqual(["A  B C", "title 2"]);
  await choose(3, "Add below");
  expect([titles(), focused()]).toEqual(["A  B  C", "title 4"]);
});

test("duplicates right below, as a section of its own", async () => {
  await dom.render(<List />);
  await choose(1, "Duplicate");
  expect([titles(), focused()]).toEqual(["A A B C", "title 2"]);
  expect(sections[1]!.id).not.toBe("a");
  expect(sections[1]!.body).toEqual(body);
});

test("a short section goes at once, and Undo brings the same one back", async () => {
  await dom.render(<List />);
  await choose(2, "Delete");
  expect([titles(), focused()]).toEqual(["A C", "Actions for section 2"]);
  await choose(2, "Delete");
  expect([titles(), focused()]).toEqual(["A", "Actions for section 1"]);
  await act(async () => undos[0]!());
  expect([titles(), focused()]).toEqual(["A B", "Actions for section 2"]);
  await act(async () => undos[1]!());
  expect(sections).toEqual(start());
});

test("without any section left, focus goes to Add section", async () => {
  await dom.render(<List />);
  for (let n = 0; n < 3; n++) await choose(1, "Delete");
  expect([titles(), focused()]).toEqual(["", "Add section"]);
});

test("a long section asks first", async () => {
  await dom.render(<List words={ASK_OVER_WORDS + 1} />);
  await choose(2, "Delete");
  expect(titles()).toBe("A B C");
  await dom.click("Keep it");
  expect(titles()).toBe("A B C");
  await choose(2, "Delete");
  await dom.click("Delete");
  expect(titles()).toBe("A C");
  expect(undos).toHaveLength(1);
});

test("a full guide only offers Copy and Delete", async () => {
  await dom.render(<List full />);
  await press(dom.button("Actions for section 1"));
  const items = [...document.querySelectorAll('[role="menuitem"]:not([data-disabled])')];
  expect(items.map((item) => item.textContent)).toEqual(["Copy", "Delete"]);
});

test("a post that can't be edited only offers Copy, and takes nothing back", async () => {
  await dom.render(<List />);
  await choose(1, "Delete");
  await dom.render(<List readOnly />);
  expect(dismissed).toHaveLength(1);
  await press(dom.button("Actions for section 1"));
  const items = [...document.querySelectorAll('[role="menuitem"]:not([data-disabled])')];
  expect(items.map((item) => item.textContent)).toEqual(["Copy"]);
});

test("Undo goes away with the list", async () => {
  await dom.render(<List />);
  await choose(1, "Delete");
  expect(dismissed).toEqual([]);
  await dom.unmount();
  expect(dismissed).toHaveLength(1);
});

test("copying gives the title and the text, as the editor copies them", () => {
  const image = {
    type: "image",
    attrs: { assetId: "22222222-2222-4222-8222-222222222222", alt: "x", src: "https://cdn.example.com/a.png" },
  };
  const { html, text } = sectionClipboard({
    title: " Install ",
    body: { type: "doc", content: [...body.content, image] },
  });
  expect(text).toBe("Install\nText.");
  expect(isOwnClipboard(html)).toBe(true);
  const holder = document.createElement("div");
  holder.innerHTML = html;
  const pasted = DOMParser.fromSchema(sectionSchema()).parse(holder);
  expect(pasted.children.map((node) => [node.type.name, node.textContent])).toEqual([
    ["heading", "Install"],
    ["paragraph", "Text."],
    ["image", ""],
  ]);
  expect(pasted.child(2).attrs.assetId).toBe(image.attrs.assetId);
  expect(sectionClipboard({ title: "", body }).text).toBe("Text.");
});
