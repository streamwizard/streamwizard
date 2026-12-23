import type { DocMark, DocNode } from "../doc";

// One of every block, mark and attribute a stored body can have, all filled
// in. schema.test.ts checks this list against the sanitizer, so a new one
// can't be left out.

const ASSET = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";

export const text = (value: string, ...marks: DocMark[]): DocNode =>
  marks.length > 0 ? { type: "text", text: value, marks } : { type: "text", text: value };
export const paragraph = (...content: (DocNode | string)[]): DocNode => ({
  type: "paragraph",
  content: content.map((item) => (typeof item === "string" ? text(item) : item)),
});
export const heading = (level: number, value: string): DocNode => ({ type: "heading", attrs: { level }, content: [text(value)] });
export const list = (type: "bulletList" | "orderedList", ...items: (string | DocNode[])[]): DocNode => ({
  type,
  ...(type === "orderedList" ? { attrs: { start: 1 } } : {}),
  content: items.map((item) => ({ type: "listItem", content: typeof item === "string" ? [paragraph(item)] : item })),
});
export const cell = (value: string, type = "tableCell"): DocNode => ({
  type,
  attrs: { colspan: 1, rowspan: 1 },
  content: [paragraph(value)],
});
export const table = (...rows: string[][]): DocNode => ({
  type: "table",
  content: rows.map((row, index) => ({
    type: "tableRow",
    content: row.map((value) => cell(value, index === 0 ? "tableHeader" : "tableCell")),
  })),
});
export const image = (attrs: Record<string, unknown> = {}): DocNode => ({
  type: "image",
  attrs: { assetId: ASSET, alt: "The scene list", decorative: false, caption: null, ...attrs },
});

export const everyMark: DocMark[] = [
  { type: "bold" },
  { type: "italic" },
  { type: "strike" },
  { type: "code" },
  { type: "link", attrs: { href: "/guides/set-up-obs#audio", postId: "7d1f0b52-6a3e-4c89-9b0d-52c1a8e4f702" } },
];

export function everyBlock(): DocNode[] {
  return [
    { type: "heading", attrs: { level: 2, anchor: "install-obs" }, content: [text("Install OBS")] },
    paragraph("Download it from the site, then ", ...everyMark.map((mark) => text(`${mark.type} words `, mark)), "and run it."),
    { type: "paragraph", content: [text("One line"), { type: "hardBreak" }, text("and the next")] },
    list("bulletList", "Add a scene", [paragraph("Add a source"), list("bulletList", "Pick the camera", "Pick the microphone")]),
    { ...list("orderedList", "Open the settings", "Set the bitrate"), attrs: { start: 3 } },
    { type: "blockquote", content: [paragraph("Six thousand is plenty for most channels.")] },
    { type: "callout", attrs: { variant: "tip" }, content: [paragraph("Test it offline before you go live.")] },
    { type: "codeBlock", attrs: { language: "json" }, content: [text('{\n  "bitrate": 6000,\n  "keyframes": 2\n}')] },
    { type: "horizontalRule" },
    image({
      decorative: true,
      caption: "Scenes on the left",
      src: "https://cdn.example.com/a.webp",
      width: 1200,
      height: 800,
      size: 50,
      align: "left",
    }),
    { type: "embed", attrs: { provider: "youtube", id: "dQw4w9WgXcQ" } },
    table(["Quality", "Bitrate"], ["Full HD", "6000"], ["HD", "4500"]),
    {
      type: "challengeDownload",
      attrs: {
        releaseSlug: "random-letter-blocks",
        loader: "paper",
        minecraftVersion: "26.4.1",
        links: {
          modrinth: "https://modrinth.com/plugin/random-letter-blocks",
          hangar: "https://hangar.papermc.io/streamwizard/random-letter-blocks",
          curseforge: "https://www.curseforge.com/minecraft/random-letter-blocks",
        },
      },
    },
    {
      type: "challengeQuickStart",
      attrs: { steps: [{ title: "Download the jar", body: "From the top of the page." }, { title: "Restart", body: "Then join." }] },
    },
    {
      type: "challengeCommands",
      attrs: {
        commands: [
          { command: "/challenge start", description: "Starts a round." },
          { command: "/challenge skip", description: "Picks another letter." },
        ],
      },
    },
    {
      type: "challengeSettings",
      attrs: {
        settings: [
          { category: "round", name: "play-seconds", default: "60", description: "How long a round takes.", config_key: "round.play" },
          { category: "round", name: "rounds", default: "10", description: "How many rounds.", config_key: "round.count" },
        ],
      },
    },
  ];
}
