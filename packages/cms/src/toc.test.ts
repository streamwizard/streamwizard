import { describe, expect, it } from "bun:test";
import type { Doc } from "./doc";
import { AnchorRegistry, extractToc, pageOutline, stampAnchors, stampShownAnchors } from "./toc";

function heading(level: number, text: string) {
  return { type: "heading", attrs: { level }, content: [{ type: "text", text }] };
}

describe("extractToc", () => {
  it("lists headings in order with unique anchors", () => {
    const doc: Doc = {
      type: "doc",
      content: [
        heading(2, "Install OBS"),
        heading(3, "Windows"),
        heading(2, "Install OBS"),
        { type: "heading", attrs: { level: 2 } },
      ],
    };
    expect(extractToc(doc)).toEqual([
      { level: 2, text: "Install OBS", anchor: "install-obs" },
      { level: 3, text: "Windows", anchor: "windows" },
      { level: 2, text: "Install OBS", anchor: "install-obs-2" },
      { level: 2, text: "", anchor: "section" },
    ]);
  });

  it("shares anchors across the docs of one page", () => {
    const anchors = new AnchorRegistry();
    anchors.claim("Setup");
    expect(extractToc({ type: "doc", content: [heading(3, "Setup")] }, anchors)[0]?.anchor).toBe("setup-2");
  });
});

describe("pageOutline", () => {
  it("numbers anchors across body and sections the same way every time", () => {
    const body: Doc = { type: "doc", content: [heading(2, "Setup")] };
    const sections = [
      { title: "Setup", body: { type: "doc", content: [heading(3, "Windows")] } as Doc },
      { title: "", body: { type: "doc", content: [] } as Doc },
    ];
    const outline = pageOutline(body, sections);
    expect(outline.bodyAnchors).toEqual(["setup"]);
    expect(outline.sections).toEqual([
      { anchor: "setup-2", headingAnchors: ["windows"] },
      { anchor: "section-2", headingAnchors: [] },
    ]);
    expect(outline.toc.map((entry) => entry.anchor)).toEqual(["setup", "setup-2", "windows", "section-2"]);
    expect(pageOutline(body, sections)).toEqual(outline);
  });
});

describe("stored anchors", () => {
  const heading = (text: string, anchor?: string) => ({
    type: "heading",
    attrs: anchor ? { level: 2, anchor } : { level: 2 },
    content: [{ type: "text", text }],
  });
  const body = (...content: Doc["content"]): Doc => ({ type: "doc", content });

  it("keeps a heading's own anchor when it is reworded", () => {
    const outline = pageOutline(body(heading("Getting started", "set-up-obs")));
    expect(outline.toc[0]?.anchor).toBe("set-up-obs");
  });

  it("falls back to the words when there is no stored anchor", () => {
    expect(pageOutline(body(heading("Set up OBS"))).toc[0]?.anchor).toBe("set-up-obs");
  });

  it("ignores an anchor that isn't a usable slug", () => {
    expect(pageOutline(body(heading("Set up OBS", "Not A Slug"))).toc[0]?.anchor).toBe("set-up-obs");
  });

  it("gives the second claim on one anchor a number", () => {
    const outline = pageOutline(body(heading("First", "shared"), heading("Second", "shared")));
    expect(outline.toc.map((entry) => entry.anchor)).toEqual(["shared", "second"]);
  });

  it("keeps a guide section's anchor when its title changes", () => {
    const outline = pageOutline(body(), [{ title: "Renamed", body: body(), anchor: "install-obs" }]);
    expect(outline.sections[0]?.anchor).toBe("install-obs");
  });
});

describe("writing anchors down", () => {
  const heading = (text: string, anchor?: string) => ({
    type: "heading",
    attrs: anchor ? { level: 3, anchor } : { level: 3 },
    content: text ? [{ type: "text", text }] : [],
  });
  const doc = (...content: Doc["content"]): Doc => ({ type: "doc", content });
  const anchorsOf = (page: { body: Doc; sections: { body: Doc; anchor?: string | null }[] }) => [
    ...page.body.content.map((node) => node.attrs?.anchor),
    ...page.sections.flatMap((section) => [section.anchor, ...section.body.content.map((node) => node.attrs?.anchor)]),
  ];

  it("never gives a new heading or section an anchor something already has", () => {
    const page = stampAnchors(doc(heading("Install")), [
      { title: "Windows", anchor: null, body: doc() },
      { title: "Install", anchor: "install", body: doc(heading("Windows", "windows")) },
    ]);
    expect(anchorsOf(page)).toEqual(["install-2", "windows-2", "install", "windows"]);
  });

  it("lets the first of two copies keep the anchor, and a section before any heading", () => {
    const page = stampAnchors(doc(heading("Setup", "setup"), heading("Setup", "setup"), heading("Intro", "start")), [
      { title: "Start", anchor: "start", body: doc() },
    ]);
    expect(anchorsOf(page)).toEqual(["setup", "setup-2", "intro", "start"]);
  });

  it("finds headings inside other blocks and leaves the rest of the doc alone", () => {
    const quote = { type: "blockquote", content: [heading("Inside")] };
    const { body } = stampAnchors(doc(quote, heading("")));
    expect(body.content).toEqual([{ type: "blockquote", content: [heading("Inside", "inside")] }, heading("")]);
  });

  it("agrees with the page once everything is written down", () => {
    const page = stampAnchors(doc(heading("A"), heading("A")), [{ title: "A", anchor: null, body: doc(heading("A")) }]);
    expect(pageOutline(page.body, page.sections).toc.map((entry) => entry.anchor)).toEqual(anchorsOf(page) as string[]);
  });

  it("keeps the links an older page shows, whichever ones were stored", () => {
    const body = doc(heading("Windows"));
    const sections = [{ title: "Two", anchor: "two", body: doc(heading("Windows", "windows")) }];
    const shown = pageOutline(body, sections).toc.map((entry) => entry.anchor);
    expect(shown).toEqual(["windows", "two", "windows-2"]);
    expect(anchorsOf(stampShownAnchors(body, sections))).toEqual(shown);
  });
});
