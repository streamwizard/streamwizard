import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { WELCOME_VARIABLES, createMessage, type FoldoutItemDraft } from "@repo/discord-message";
import { FoldoutElement } from "./foldout-element";
import { FoldoutPart } from "./foldout-part";
import { MessageBuilder } from "./message-builder";

const item = (patch: Partial<FoldoutItemDraft> = {}): FoldoutItemDraft => ({ label: "Question", description: "", text: "Answer", expanded: false, ...patch });

const foldoutOf = (...items: FoldoutItemDraft[]) => {
  const message = createMessage([{ type: "foldout", items }]);
  const [foldout] = message.elements;
  if (foldout?.type !== "foldout") throw new Error("expected a fold-out");
  return { message, foldout };
};

/** The fold-out as the server sends it. */
const render = (...items: FoldoutItemDraft[]) =>
  renderToStaticMarkup(<FoldoutElement foldout={foldoutOf(...items).foldout} variables={WELCOME_VARIABLES} onChange={() => {}} />);

describe("a fold-out", () => {
  test("each part starts the way it arrives in Discord", () => {
    const html = render(item({ label: "Closed" }), item({ label: "Open", expanded: true }));
    expect(html).toMatch(/aria-label="Closed" aria-expanded="false"/);
    expect(html).toMatch(/aria-label="Open" aria-expanded="true"/);
    // The text of a closed part is there for its button to point at, but hidden.
    expect(html.match(/<div id="[^"]+" hidden="">/g)).toHaveLength(1);
  });

  test("the button says which text it opens", () => {
    const html = render(item());
    const id = /aria-label="Question" aria-expanded="false" aria-controls="([^"]+)"/.exec(html)?.[1];
    expect(id).toBeTruthy();
    expect(html.includes(`<div id="${id}" hidden=""`)).toBe(true);
  });

  test("a title and a description show markdown as typed, the text doesn't", () => {
    const html = render(item({ label: "**a**", description: "*b*", text: "**c**" }));
    expect(html).toContain("**a**");
    expect(html).toContain("*b*");
    expect(html).toMatch(/<strong[^>]*>c<\/strong>/);
  });

  test("Discord cuts a long title off, the text box to change it doesn't", () => {
    const ignore = () => {};
    const title = (startEditing: boolean) => {
      const html = renderToStaticMarkup(
        <FoldoutPart
          item={foldoutOf(item()).foldout.items[0]!}
          open={false}
          sortable={false}
          variables={[]}
          startEditing={startEditing}
          onOpenChange={ignore}
          onChange={ignore}
          onRemove={ignore}
          onCaret={ignore}
          onLinkShortcut={ignore}
        />,
      );
      return /<[^>]*aria-label="Fold-out title"[^>]*>/.exec(html)?.[0] ?? "";
    };
    expect(title(false)).toMatch(/^<div.*text-ellipsis whitespace-nowrap/);
    expect(title(true)).toStartWith("<textarea");
    expect(title(true)).not.toMatch(/text-ellipsis|whitespace-nowrap|w-fit/);
  });

  test("placeholders are chips in every text", () => {
    const html = render(item({ label: "{server}", description: "{member_count}", text: "{user}" }));
    for (const label of ["New member (mention)", "Server name", "Member count"]) expect(html).toContain(`>${label}</span>`);
  });

  test("one part has nothing to be moved past", () => {
    expect(render(item())).not.toContain('aria-label="Move Question"');
    expect(render(item(), item())).toContain('aria-label="Move Question"');
  });
});

test("the builder shows a fold-out with its problems under it", () => {
  const html = renderToStaticMarkup(
    <MessageBuilder value={foldoutOf().message} onChange={() => {}} presets={[]} variables={[]} themes={[]} bot={{ name: "Bot" }} />,
  );
  expect(html).toContain("No parts yet.");
  expect(html).toContain("This fold-out has no parts. Add one or remove the fold-out.");
});
