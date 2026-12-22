import { describe, expect, it } from "bun:test";
import { CHALLENGE_BLOCKS, EMPTY_CHALLENGE_FIELDS, challengeFromDoc, pageOutline, sanitizeDoc } from "@repo/cms";
import { CONTENT_TEMPLATES, findTemplate, startsFor, templatesFor } from "@/lib/cms/editor/templates";

describe("CONTENT_TEMPLATES", () => {
  it("every template is content the renderer can draw", () => {
    // The test that earns its keep: a template shipping an unknown node would
    // arrive in the editor and be thrown away on the first save.
    for (const template of CONTENT_TEMPLATES) {
      const content = template.build();
      expect(sanitizeDoc(content.body).issues).toEqual([]);
      for (const section of content.sections) expect(sanitizeDoc(section.body).issues).toEqual([]);
    }
  });

  it("every template's headings get their own anchor", () => {
    for (const template of CONTENT_TEMPLATES) {
      const content = template.build();
      const outline = pageOutline(content.body, content.sections);
      const anchors = outline.toc.map((entry) => entry.anchor);
      expect(new Set(anchors).size).toBe(anchors.length);
      expect(anchors.every(Boolean)).toBe(true);
    }
  });

  it("has unique ids", () => {
    const ids = CONTENT_TEMPLATES.map((template) => template.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("templatesFor", () => {
  it("offers the guide skeleton only to guides", () => {
    expect(templatesFor("guide").map((template) => template.id)).toContain("how-to");
    expect(templatesFor("blog").map((template) => template.id)).not.toContain("how-to");
  });

  it("offers blank to every type", () => {
    expect(templatesFor("blog").map((template) => template.id)).toContain("blank");
    expect(templatesFor("guide").map((template) => template.id)).toContain("blank");
    expect(templatesFor("challenge").map((template) => template.id)).toContain("blank");
  });

  it("offers the challenge starter only to challenges", () => {
    expect(templatesFor("challenge").map((template) => template.id)).toEqual(["blank", "challenge"]);
    expect(findTemplate("blog", "challenge")).toBeNull();
    const body = findTemplate("challenge", "challenge")!.build().body;
    expect(pageOutline(body, []).toc.map((entry) => entry.text)).toEqual([
      "Rules",
      "Run it on your server",
      "Commands",
      "Settings",
    ]);
  });

  it("starts a challenge with every challenge block, the download first, and sanitizes cleanly", () => {
    const body = findTemplate("challenge", "challenge")!.build().body;
    const blocks = Object.values(CHALLENGE_BLOCKS) as string[];
    expect(body.content.map((node) => node.type).filter((type) => blocks.includes(type))).toEqual([
      CHALLENGE_BLOCKS.download,
      CHALLENGE_BLOCKS.quickStart,
      CHALLENGE_BLOCKS.commands,
      CHALLENGE_BLOCKS.settings,
    ]);
    expect(body.content[0]?.type).toBe(CHALLENGE_BLOCKS.download);
    const { doc, issues } = sanitizeDoc(body);
    expect(issues).toEqual([]);
    expect(challengeFromDoc(doc)).toEqual(EMPTY_CHALLENGE_FIELDS);
  });

  it("only a guide template has sections", () => {
    for (const template of templatesFor("blog")) expect(template.build().sections).toEqual([]);
  });
});

describe("startsFor", () => {
  const offered = (type: Parameters<typeof startsFor>[0]) =>
    startsFor(type).map((start) => `${start.type}: ${start.template.name}`);

  it("offers a release post and a how-to guide for a new post", () => {
    expect(offered("blog")).toEqual(["blog: Blank", "blog: Release post", "blog: Troubleshooting", "guide: How-to guide"]);
  });

  it("only offers what the create action accepts", () => {
    for (const type of ["blog", "guide", "challenge"] as const)
      for (const start of startsFor(type)) expect(findTemplate(start.type, start.template.id)).toBe(start.template);
  });

  it("keeps the other buttons to their own kind", () => {
    expect(offered("guide")).toEqual(["guide: Blank", "guide: How-to guide", "guide: Troubleshooting"]);
    expect(offered("challenge")).toEqual(["challenge: Blank", "challenge: Challenge"]);
  });
});

describe("findTemplate", () => {
  it("refuses a template that doesn't fit the kind of post", () => {
    expect(findTemplate("blog", "how-to")).toBeNull();
    expect(findTemplate("guide", "how-to")?.id).toBe("how-to");
  });

  it("treats an unknown or missing id as no template", () => {
    expect(findTemplate("blog", "../../etc/passwd")).toBeNull();
    expect(findTemplate("blog", undefined)).toBeNull();
  });
});
