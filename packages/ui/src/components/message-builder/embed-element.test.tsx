import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { createMessage, type EmbedDraft } from "@repo/discord-message";
import { MessageBuilder } from "./message-builder";

const pictures = [{ key: "member" as const, label: "Their profile picture", url: "https://cdn.example/a.png" }];
const PLACES = ["the author&#x27;s picture", "the picture in the corner", "the large picture", "the footer&#x27;s picture"];

const draw = (patch: Partial<EmbedDraft> = {}, more: Partial<React.ComponentProps<typeof MessageBuilder>> = {}) =>
  renderToStaticMarkup(
    <MessageBuilder
      value={createMessage([{ type: "embed", title: "Hi", description: "Text", color: 0, fields: [], footer: "", ...patch }])}
      onChange={() => {}}
      presets={[]}
      variables={[]}
      themes={[]}
      bot={{ name: "Bot" }}
      {...more}
    />,
  );

test("every part of a text block is there to fill in, and the empty ones stay out of the preview", () => {
  const html = draw();
  for (const part of ["Embed author", "Embed title", "Embed text", "Embed footer"]) expect(html).toContain(`aria-label="${part}"`);
  expect(html).toContain("Add a row of text");
  const author = /<div[^>]*aria-label="Embed author"[^>]*>/.exec(html)?.[0];
  expect(author).toContain("group-data-preview/builder:hidden");
  expect(/<div[^>]*aria-label="Embed title"[^>]*>/.exec(html)?.[0]).not.toContain("group-data-preview/builder:hidden");
});

test("there is a place for every picture, only where there is one to pick or upload", () => {
  const onUploadImage = async () => "https://cdn.example/b.png";
  for (const place of PLACES) {
    expect(draw()).not.toContain(place);
    expect(draw({}, { pictures })).toContain(`aria-label="Add ${place}"`);
    expect(draw({}, { onUploadImage })).toContain(`aria-label="Add ${place}"`);
  }
});

test("a picture shows where Discord puts it, also where no other can be uploaded", () => {
  expect(draw({ picture: "member" }, { pictures })).toContain('aria-label="Change the picture in the corner"');
  expect(draw({ image: { url: "https://cdn.example/b.png" } })).toMatch(/aria-label="Change the large picture".*src="https:\/\/cdn.example\/b.png"/);
});

test("templates get a button only where there are some", () => {
  const templates = [{ id: "a", label: "A", description: "", message: createMessage() }];
  expect(draw()).not.toContain("Templates");
  expect(draw({}, { templates })).toContain("Templates");
});

test("two rows of two line up, as they will in Discord", () => {
  const spans = (...rows: string[][]) => {
    const fields = rows.flatMap((row, at) => row.map((value, i) => ({ name: "", value, inline: row.length > 1, ...(at > 0 && i === 0 && { newRow: true }) })));
    return [...draw({ fields }).matchAll(/sm:col-span-(\d+)/g)].map(([, span]) => Number(span));
  };
  expect(spans(["a", "b"])).toEqual([6, 6]);
  expect(spans(["a", "b"], ["c", "d"])).toEqual([4, 4, 4, 4]);
  expect(spans(["a", "b"], ["c"])).toEqual([6, 6, 12]);
  const two = draw({ fields: ["a", "b", "c", "d"].map((value, i) => ({ name: "", value, inline: true, ...(i === 2 && { newRow: true }) })) });
  expect(two.split("sm:col-start-1").length - 1).toBe(2);
});

test("a text without words is a box to fill in, not a mistake", () => {
  const html = draw({ fields: [{ name: "", value: "", inline: false }] });
  expect(html).toContain('aria-label="Text in a row"');
  expect(html).not.toContain("#f23f43]");
});
