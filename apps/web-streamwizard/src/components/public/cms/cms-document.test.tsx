import { describe, expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { pageOutline, type Doc } from "@repo/cms";
import type { ChallengeSummary } from "@/lib/cms/challenge";
import { CMS_PROSE, CmsDocument } from "./cms-document";

const ASSET = "0b9f7c1e-6a3d-4c55-9b0e-2f1a8d7e6c4b";

function render(
  doc: Doc,
  resolve: (
    attrs: Record<string, unknown>,
  ) => { src: string; width: number | null; height: number | null } | null = () => null,
  extra: { challenge?: ChallengeSummary; proseClassName?: string } = {},
) {
  const outline = pageOutline(doc);
  return renderToStaticMarkup(
    <CmsDocument
      doc={doc}
      anchors={outline.bodyAnchors}
      resolveImage={resolve}
      parentHost="streamwizard.org"
      {...extra}
    />,
  );
}

const text = (value: string, marks?: Doc["content"][number]["marks"]) => ({ type: "text", text: value, marks });

describe("CmsDocument", () => {
  it("gives headings the anchors pageOutline hands out", () => {
    const html = render({
      type: "doc",
      content: [
        { type: "heading", attrs: { level: 2 }, content: [text("Setup")] },
        { type: "heading", attrs: { level: 3 }, content: [text("Setup")] },
      ],
    });
    expect(html).toContain('<h2 id="setup"');
    expect(html).toContain('<h3 id="setup-2"');
  });

  it("renders marks with the link outermost and external links marked", () => {
    const html = render({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            text("docs", [{ type: "bold" }, { type: "link", attrs: { href: "https://docs.streamwizard.org" } }]),
          ],
        },
      ],
    });
    expect(html).toBe(
      '<p><a href="https://docs.streamwizard.org/" rel="noopener noreferrer"><strong>docs</strong></a></p>',
    );
  });

  it("never renders an unsafe link, even if one got stored", () => {
    const html = render({
      type: "doc",
      content: [
        { type: "paragraph", content: [text("click", [{ type: "link", attrs: { href: "javascript:alert(1)" } }])] },
      ],
    });
    expect(html).toBe("<p>click</p>");
  });

  it("drops nodes it doesn't know", () => {
    expect(
      render({
        type: "doc",
        content: [
          { type: "iframe", attrs: { src: "https://evil.example" } },
          { type: "paragraph", content: [text("ok")] },
        ],
      }),
    ).toBe("<p>ok</p>");
  });

  it("builds embed iframes from provider and id only", () => {
    const html = render({
      type: "doc",
      content: [{ type: "embed", attrs: { provider: "twitch_clip", id: "Clip-1" } }],
    });
    expect(html).toContain(
      'src="https://clips.twitch.tv/embed?clip=Clip-1&amp;parent=streamwizard.org&amp;autoplay=false"',
    );
    expect(html).toContain('title="Twitch clip"');
  });

  it("shows images only when they resolve, with empty alt when decorative", () => {
    const doc: Doc = {
      type: "doc",
      content: [{ type: "image", attrs: { assetId: ASSET, alt: "OBS window", decorative: true } }],
    };
    expect(render(doc)).toBe("");
    const html = render(doc, () => ({ src: "https://cdn.streamwizard.org/cms/x.png", width: null, height: null }));
    expect(html).toContain('alt=""');
    expect(html).not.toContain("OBS window");
  });

  it("marks table headers as column headers", () => {
    const html = render({
      type: "doc",
      content: [
        {
          type: "table",
          content: [
            {
              type: "tableRow",
              content: [{ type: "tableHeader", content: [{ type: "paragraph", content: [text("Setting")] }] }],
            },
          ],
        },
      ],
    });
    expect(html).toContain('<th scope="col"><p>Setting</p></th>');
  });
});

describe("CmsDocument challenge blocks", () => {
  const PAPER: ChallengeSummary = { releaseSlug: "random-letter-blocks", loader: "paper", minecraftVersion: "26.4.1" };
  const setting = (category: string, name: string) => ({
    category,
    name,
    default: "60",
    description: "How long",
    config_key: "",
  });
  const blocks: Doc = {
    type: "doc",
    content: [
      { type: "paragraph", content: [text("Rules")] },
      { type: "challengeDownload", attrs: { releaseSlug: "random-letter-blocks", loader: "paper" } },
      { type: "challengeQuickStart", attrs: {} },
      { type: "challengeCommands", attrs: { commands: [{ command: "/challenge start", description: "Go" }] } },
      {
        type: "challengeSettings",
        attrs: { settings: [setting("round", "play-seconds"), setting("area", "below")] },
      },
      { type: "challengeSettings", attrs: { settings: [setting("round", "countdown"), setting("timer", "show")] } },
      { type: "paragraph", content: [text("Have fun")] },
    ],
  };

  it("renders nothing without the page's challenge data", () => {
    expect(render(blocks)).toBe("<p>Rules</p><p>Have fun</p>");
  });

  it("draws the quick start, commands and settings where the author put them", () => {
    const html = render(blocks, undefined, { challenge: PAPER });
    expect(html).toContain("On a Paper or Purpur server for Minecraft 26.4.1. Restart.");
    expect(html).toContain("/challenge start");
    expect(html).toContain("play-seconds");
    expect(html).toContain("https://github.com/streamwizard/minecraft-challenges/tree/main/plugins/random-letter-blocks");
    expect(html.indexOf("Rules")).toBeLessThan(html.indexOf("Paper or Purpur"));
    expect(html.indexOf("countdown")).toBeLessThan(html.indexOf("Have fun"));
    // The download block is the box next to the title, not part of the body.
    expect(html).not.toContain('data-cms-block="challengeDownload"');
  });

  it("words the quick start for a Fabric mod", () => {
    const html = render(blocks, undefined, { challenge: { ...PAPER, loader: "fabric" } });
    expect(html).toContain("Fabric API");
    expect(html).not.toContain("Paper or Purpur");
  });

  it("draws the steps the author wrote, with code, links and {version}", () => {
    const own: Doc = {
      type: "doc",
      content: [
        {
          type: "challengeQuickStart",
          attrs: {
            steps: [
              { title: "Get `Paper`", body: "Grab [Paper](https://papermc.io) for {version}." },
              { title: "Start", body: "" },
            ],
          },
        },
      ],
    };
    const html = render(own, undefined, { challenge: PAPER });
    expect(html).toContain("<code");
    expect(html).toContain('href="https://papermc.io');
    expect(html).toContain("for 26.4.1.");
    expect(html).not.toContain("Download the jar");
  });

  it("gives two settings blocks on one page their own tab ids", () => {
    const html = render(blocks, undefined, { challenge: PAPER });
    const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]);
    expect(ids.length).toBeGreaterThan(0);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("skips blocks with nothing to show", () => {
    const html = render(
      { type: "doc", content: [{ type: "challengeCommands", attrs: { commands: [] } }] },
      undefined,
      { challenge: PAPER },
    );
    expect(html).toBe("");
  });

  it("keeps the blocks out of the prose wrapper", () => {
    const html = render(blocks, undefined, { challenge: PAPER, proseClassName: "prose" });
    expect(html.startsWith('<div class="prose"><p>Rules</p></div><div data-cms-block="challengeQuickStart"')).toBe(true);
    expect(html.endsWith('<div class="prose"><p>Have fun</p></div>')).toBe(true);
  });
});

describe("CMS_PROSE", () => {
  it("takes its colours from the theme, so lines and code show in light mode too", () => {
    const fixed = CMS_PROSE.split(" ").filter((name) => /-(white|black)\b/.test(name) && !name.startsWith("dark:"));
    expect(fixed).toEqual([]);
  });
});
