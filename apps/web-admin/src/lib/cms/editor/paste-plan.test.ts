import { describe, expect, test } from "bun:test";
import { planPaste, type PasteInput, type PastePlan } from "./paste-plan";

const PNG = { name: "image.png", type: "image/png" };
const WORD = `<html xmlns:o="urn:schemas-microsoft-com:office:office"><head><meta name=Generator content="Microsoft Word 15">
<style><!-- p.MsoNormal {margin:0cm;} --></style></head><body><!--StartFragment-->
<p class=MsoNormal>Open <b>Settings</b> first.<o:p></o:p></p><!--EndFragment--></body></html>`;
const EXCEL = `<html xmlns:x="urn:schemas-microsoft-com:office:excel"><head><meta name=Generator content="Microsoft Excel 15"></head>
<body><table><!--StartFragment--><tr height=20><td class=xl65>Bitrate</td><td align=right>6000</td></tr><!--EndFragment--></table></body></html>`;
const EDGE = '<html><body><!--StartFragment--><a href="https://obsproject.com/">Download | OBS</a><!--EndFragment--></body></html>';
const OWN = '<p data-sw-cms="1">https://obsproject.com/</p>';
const YOUTUBE = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";

const plan = (input: Partial<PasteInput>) =>
  planPaste({ html: "", text: "", files: [], place: "text", overWords: false, ...input });

describe("planPaste", () => {
  test("text from Word and cells from Excel are kept, not the picture of them", () => {
    expect(plan({ html: WORD, text: "Open Settings first.\r\n", files: [PNG] })).toEqual({ kind: "html" });
    expect(plan({ html: EXCEL, text: "Bitrate\t6000\r\n", files: [PNG] })).toEqual({ kind: "html" });
  });

  test("a picture copied or dragged from a web page is an image, whatever comes with it", () => {
    const image: PastePlan = { kind: "images", use: [0], refused: [] };
    const tag = '<meta charset="utf-8"><a href="https://example.com/"><img src="https://example.com/cat.png" alt="Cat"></a>';
    expect(plan({ html: tag, files: [PNG] })).toEqual(image);
    expect(plan({ html: tag, text: "https://example.com/cat.png", files: [PNG], overWords: true })).toEqual(image);
    // A file copied in macOS Finder brings its name.
    expect(plan({ text: "cat.png", files: [PNG] })).toEqual(image);
  });

  test("every image counts, not only the first", () => {
    const files = [PNG, { name: "b.jpg", type: "image/jpeg" }, { name: "c.webp", type: "image/webp" }];
    expect(plan({ files })).toEqual({ kind: "images", use: [0, 1, 2], refused: [] });
  });

  test("a file that can't be used is named, with what to do instead", () => {
    const files = [
      { name: "photo.HEIC", type: "" },
      PNG,
      { name: "logo.svg", type: "image/svg+xml" },
      { name: "clip.mp4", type: "video/mp4" },
      { name: "guide.docx", type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
      { name: "notes.pdf", type: "application/pdf" },
    ];
    expect(plan({ files })).toEqual({
      kind: "images",
      use: [1],
      refused: [
        "photo.HEIC can't be added. Save it as JPG first.",
        "logo.svg can't be added. Save it as PNG first.",
        "clip.mp4 can't be added. Put the video on YouTube or Twitch, then paste its link.",
        'guide.docx can\'t be added. Use "Import a Word file" in the toolbar.',
        "notes.pdf can't be added. Use a JPG, PNG, WebP, AVIF or GIF image.",
      ],
    });
  });

  test("one address over selected words links them, also when the page title comes with it", () => {
    const link: PastePlan = { kind: "link", href: "https://obsproject.com/" };
    expect(plan({ text: "https://obsproject.com/", overWords: true })).toEqual(link);
    expect(plan({ text: "https://obsproject.com/\n", html: EDGE, overWords: true })).toEqual(link);
    expect(plan({ text: YOUTUBE, overWords: true })).toMatchObject({ kind: "link" });
  });

  test("more than one address, or an address in a sentence, is text", () => {
    expect(plan({ text: "https://a.example https://b.example", overWords: true })).toEqual({ kind: "text" });
    expect(plan({ text: "see https://a.example", overWords: true })).toEqual({ kind: "text" });
  });

  test("a video address becomes a video in an empty paragraph, and nowhere else", () => {
    expect(plan({ text: YOUTUBE, place: "emptyParagraph" })).toEqual({
      kind: "embed",
      embed: { provider: "youtube", id: "dQw4w9WgXcQ" },
      href: YOUTUBE,
    });
    expect(plan({ text: "https://clips.twitch.tv/FunnyClip", place: "emptyParagraph" })).toMatchObject({ kind: "embed" });
    expect(plan({ text: YOUTUBE })).toEqual({ kind: "text" });
    expect(plan({ text: "https://obsproject.com/", html: EDGE, place: "emptyParagraph" })).toEqual({ kind: "html" });
  });

  test("Markdown is read as Markdown, also from a chat or a code editor that adds its colours", () => {
    const text = "## Setup\n\n- one\n- two";
    expect(plan({ text })).toEqual({ kind: "markdown" });
    expect(plan({ text, html: "<div><div><span style='color:#569cd6'>## Setup</span></div></div>" })).toEqual({
      kind: "markdown",
    });
    expect(plan({ text, html: "<div><b>## Setup</b></div>", codeLanguage: "markdown" })).toEqual({ kind: "markdown" });
  });

  test("formatted text and code aren't Markdown, even when they have its signs in them", () => {
    const text = "# Install\n\n- one\n- two";
    expect(plan({ text, html: "<h2># Install</h2><ul><li>one</li><li>two</li></ul>" })).toEqual({ kind: "html" });
    expect(plan({ text, html: WORD })).toEqual({ kind: "html" });
    expect(plan({ text, html: "<div># Install</div>", codeLanguage: "python" })).toEqual({ kind: "html" });
  });

  test("in a code block, and without formatting, it is always the text", () => {
    const everything = { html: EXCEL, text: YOUTUBE, files: [PNG], overWords: true };
    expect(plan({ ...everything, place: "code" })).toEqual({ kind: "text" });
    expect(plan({ ...everything, plain: true })).toEqual({ kind: "text" });
    expect(plan({ text: "## Setup\n\n- one\n- two", plain: true })).toEqual({ kind: "text" });
  });

  test("our own content comes before everything else", () => {
    expect(plan({ html: OWN, text: "## https://obsproject.com/", files: [PNG], overWords: true })).toEqual({ kind: "own" });
  });
});
