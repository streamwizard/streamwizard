import { afterAll, beforeAll, describe, expect, it, mock } from "bun:test";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { renderToReadableStream } from "react-dom/server";
import { CHALLENGE_BLOCKS, type DocNode } from "@repo/cms";
import type { PostPlace } from "@repo/schemas/cms-preview-messages";
import type { ChallengeView } from "@/lib/cms/challenge";
import { env } from "@/lib/env";
import type { ArticleData } from "../cms-article";
import { ContentArticle } from "../content-article";

// The places of the blocks are only in the preview inside the editor. Every
// other page has the HTML it has always had.

let dest = "document";
const real = { ...(await import("next/headers")) };
mock.module("next/headers", () => ({ ...real, headers: async () => new Headers({ "sec-fetch-dest": dest }) }));
const { PreviewPost } = await import("./preview-post");
const { WEB_ADMIN_URL, NEXT_PUBLIC_CDN_URL } = env;
beforeAll(() => {
  Object.assign(env, { WEB_ADMIN_URL: "https://admin.example", NEXT_PUBLIC_CDN_URL: "https://cdn.example" });
});
afterAll(() => {
  Object.assign(env, { WEB_ADMIN_URL, NEXT_PUBLIC_CDN_URL });
  mock.module("next/headers", () => real);
});

const text = (value: string): DocNode => ({ type: "paragraph", content: [{ type: "text", text: value }] });
const wrap = (type: string, ...content: DocNode[]): DocNode => ({ type, content });
const BODY: DocNode[] = [
  text("Intro"),
  { ...text("Setup"), type: "heading", attrs: { level: 2 } },
  wrap("bulletList", wrap("listItem", text("One")), wrap("listItem", text("Two"))),
  { type: "callout", attrs: { variant: "tip" }, content: [text("Careful")] },
  wrap("table", wrap("tableRow", wrap("tableCell", text("A cell")))),
  { type: "codeBlock", content: [{ type: "text", text: "bun test" }] },
  { type: "horizontalRule" },
  { type: "image", attrs: { assetId: "picture", alt: "The OBS window" } },
  { type: "embed", attrs: { provider: "youtube", id: "dQw4w9WgXcQ" } },
];
const COMMANDS = { type: CHALLENGE_BLOCKS.commands, attrs: { commands: [{ command: "/challenge start", description: "Go" }] } };
const doc = (...content: DocNode[]) => ({ type: "doc" as const, content });

const ARTICLE: ArticleData = {
  type: "guide",
  title: "Set up alerts",
  summary: "Add the alert box.",
  cover: { src: "https://cdn.example/cover.png", width: 1600, height: 900, alt: "Alerts", position: "50% 50%" },
  ...{ authors: [], categories: [], tags: [], related: [], prerequisites: [] },
  ...{ readingMinutes: 3, publishedAt: null, updatedAt: null, difficulty: null, estimatedMinutes: null, challenge: null },
  body: doc(...BODY),
  sections: [{ title: "First step", body: doc(text("Do this")) }],
};
const CHALLENGE: ArticleData = {
  ...{ ...ARTICLE, type: "challenge", sections: [] },
  body: doc(text("Rules"), COMMANDS),
  challenge: { releaseSlug: "x", loader: "paper", minecraftVersion: "26.4.1", links: {} } as unknown as ChallengeView,
};

async function html(node: React.ReactNode): Promise<string> {
  const router = { refresh() {} } as AppRouterInstance;
  const stream = await renderToReadableStream(<AppRouterContext.Provider value={router}>{node}</AppRouterContext.Provider>);
  await stream.allReady;
  return new Response(stream).text();
}

const assets = new Map([["picture", { key: "cms/picture.png", width: 800, height: 600 }]]);

async function preview(article: ArticleData, purpose: string, requestedFor: string) {
  dest = requestedFor;
  const post = { state: "active", link: { purpose }, contentId: "post", article, assets, release: null };
  const shows = { page: "draft", lockVersion: 1 } as const;
  return html(await PreviewPost({ token: "token", view: "page", notice: "Draft preview", post: post as never, shows }));
}

const attributes = (page: string) => page.match(/ data-place[^=\s>]*="[^"]*"/g) ?? [];
const placesOf = (page: string) =>
  attributes(page).map((one) => JSON.parse(one.slice(13, -1).replaceAll("&quot;", '"')) as PostPlace);

describe("a preview", () => {
  it.each([
    ["a shared link in a tab", "share", "document"],
    ["a shared link in a frame", "share", "iframe"],
    ["a refresh of a shared link", "share", "empty"],
    ["the editor's own link in a tab", "editor", "document"],
  ])("has no places in %s", async (_what, purpose, requestedFor) => {
    for (const article of [ARTICLE, CHALLENGE]) {
      expect(await preview(article, purpose, requestedFor)).not.toContain("data-place");
    }
  });

  it.each(["iframe", "empty"])("has the place of each block inside the editor (%s), and is the same page otherwise", async (requestedFor) => {
    for (const article of [ARTICLE, CHALLENGE]) {
      const inEditor = await preview(article, "editor", requestedFor);
      const alone = await preview(article, "editor", "document");
      const [from, to] = [inEditor.indexOf("<article"), inEditor.indexOf("</article>")];
      const without = inEditor.slice(from, to).replaceAll(/ data-place="[^"]*"/g, "");
      expect(alone).toContain(without);
      expect(attributes(inEditor.slice(from, to))).toHaveLength(attributes(inEditor).length);
    }
  });

  it("gives every kind of block its own place", async () => {
    const block = (path: number[], node: string, start: string) => ({ kind: "block", path, node, start });
    expect(placesOf(await preview(ARTICLE, "editor", "iframe"))).toEqual([
      { kind: "field", field: "title" },
      { kind: "field", field: "summary" },
      { kind: "field", field: "coverAssetId" },
      block([0], "paragraph", "Intro"),
      block([1], "heading", "Setup"),
      block([2, 0, 0], "paragraph", "One"),
      block([2, 1, 0], "paragraph", "Two"),
      block([3, 0], "paragraph", "Careful"),
      block([4, 0, 0, 0], "paragraph", "A cell"),
      block([5], "codeBlock", "bun test"),
      block([6], "horizontalRule", ""),
      block([7], "image", "picture"),
      block([8], "embed", "youtube dQw4w9WgXcQ"),
      { kind: "section", section: 0, start: "First step" },
      { ...block([0], "paragraph", "Do this"), section: 0 },
    ] as PostPlace[]);
    expect(placesOf(await preview(CHALLENGE, "editor", "iframe")).slice(3)).toEqual([
      block([0], "paragraph", "Rules"),
      block([1], CHALLENGE_BLOCKS.commands, CHALLENGE_BLOCKS.commands),
    ] as PostPlace[]);
  });
});

it("a published page has no places", async () => {
  for (const data of [ARTICLE, CHALLENGE]) {
    const page = await html(<ContentArticle data={data} resolveImage={() => null} parentHost="site.example" />);
    expect(page).toContain("Set up alerts");
    expect(page).not.toContain("data-place");
  }
});
