import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { type ButtonsElement, createMessage, type ElementDraft, type EmbedElement, type FoldoutElement } from "@repo/discord-message";
import { MessageBuilder } from "../message-builder";
import { ButtonsPanel } from "./buttons-panel";
import { EmbedPanel } from "./embed-panel";
import { FoldoutPanel } from "./foldout-panel";

const embed = { type: "embed" as const, title: "Hi", description: "Text", color: 0, fields: [], footer: "" };
const field = (inline: boolean) => ({ name: "Name", value: "Value", inline });
const links = (...labels: string[]) => ({ type: "buttons" as const, buttons: labels.map((label) => ({ kind: "link" as const, label, url: "https://example.com" })) });
const make = <T,>(draft: ElementDraft) => createMessage([draft]).elements[0] as T;
const nothing = () => {};

const builder = (...drafts: ElementDraft[]) =>
  renderToStaticMarkup(<MessageBuilder value={createMessage(drafts)} onChange={nothing} presets={[]} variables={[]} themes={[]} bot={{ name: "Bot" }} />);
const panels = (html: string) => [...html.matchAll(/<section aria-label="([^"]+)"/g)].map(([, name]) => name);

test("the column next to the message starts at the banner, and at the first part without one", () => {
  const banner = { type: "banner" as const, text: "Hi", image: null };
  expect(panels(builder(embed, banner))).toEqual(["Banner"]);
  expect(panels(builder(embed, embed))).toEqual(["Text block 1 of 2"]);
  expect(panels(builder(links("Go"), embed))).toEqual(["Buttons"]);
  expect(panels(builder())).toEqual([]);
});

test("a text block only has the settings that do something", () => {
  const panel = (patch: object, more = {}) => renderToStaticMarkup(<EmbedPanel embed={make<EmbedElement>({ ...embed, ...patch })} pictures={[]} fieldId={null} onPickField={nothing} onChange={nothing} {...more} />);
  expect(panel({})).toContain("Color of the line");
  expect(panel({})).not.toContain("In the corner");
  expect(panel({}, { onUploadImage: async () => "" })).toMatch(/In the corner.*Add.*Next to the footer/);
  expect(panel({ picture: { url: "https://cdn.example/a.png" } })).toMatch(/src="https:\/\/cdn.example\/a.png".*In the corner.*Change/);

  // Rows are picked by how many texts they have, as long as Discord takes more.
  const sizes = (count: number) => [...panel({ fields: Array.from({ length: count }, () => field(false)) }).matchAll(/aria-label="(One|Two|Three) texts?/g)].map(([, size]) => size);
  expect(sizes(0)).toEqual(["One", "Two", "Three"]);
  expect(sizes(23)).toEqual(["One", "Two"]);
  expect(sizes(25)).toEqual([]);
  expect(panel({ fields: Array.from({ length: 25 }, () => field(false)) })).toContain("Remove a row to add another");
});

test("the settings are of the button somebody clicked, and of the first one until then or when it is gone", () => {
  const row = make<ButtonsElement>(links("One", "Two"));
  const label = (id: string | null) =>
    /value="(One|Two)"/.exec(renderToStaticMarkup(<ButtonsPanel row={row} choices={{}} picked={id === null ? null : { id, focus: 1 }} onPick={nothing} onChange={nothing} />))?.[1];
  expect([label(null), label(row.buttons[1]!.id), label("gone")]).toEqual(["One", "Two", "One"]);
  const full = renderToStaticMarkup(<ButtonsPanel row={make(links("1", "2", "3", "4", "5"))} choices={{}} picked={null} onPick={nothing} onChange={nothing} />);
  expect(full).not.toContain("Add a button");
});

test("a fold-out says which parts are open when it arrives", () => {
  const item = { label: "Rules", description: "", text: "Text", expanded: true };
  const html = renderToStaticMarkup(<FoldoutPanel foldout={make<FoldoutElement>({ type: "foldout", items: [item, { ...item, label: "", expanded: false }] })} onChange={nothing} />);
  expect(html).toMatch(/Rules<\/span><button[^>]*aria-checked="true"/);
  expect(html).toMatch(/Untitled part<\/span><button[^>]*aria-checked="false"/);
});

test("a text in a row that was clicked gets the settings of its row", () => {
  const panel = (picked: number, ...inline: boolean[]) => {
    const block = make<EmbedElement>({ ...embed, fields: inline.map(field) });
    return renderToStaticMarkup(<EmbedPanel embed={block} pictures={[]} fieldId={block.fields[picked]!.id} onPickField={nothing} onChange={nothing} />);
  };
  const moves = (html: string) => [...html.matchAll(/(Left|Right|Up|Down)<\/button>/g)].map(([, way]) => way);
  const size = (html: string) => /aria-pressed="true"[^>]*aria-label="(\w+)/.exec(html)?.[1];

  const middle = panel(1, false, true, true, false);
  expect(panels(middle)).toEqual(["Row of text 2 of 3"]);
  expect(size(middle)).toBe("Two");
  expect(moves(middle)).toEqual(["Up", "Down", "Right"]);
  // One row with one text can't go anywhere.
  expect(panels(panel(0, false))).toEqual(["Row of text"]);
  expect(moves(panel(0, false))).toEqual([]);
});
