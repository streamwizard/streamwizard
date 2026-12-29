import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { renderToReadableStream } from "react-dom/server";
import { ContentArticle } from "@/components/public/cms/content-article";
import { env } from "@/lib/env";
import * as releases from "@/lib/minecraft/releases";
import * as assetQueries from "@repo/supabase/queries/cms/assets";
import * as previewQueries from "@repo/supabase/queries/cms/preview";
import type { Json } from "@repo/supabase/types/supabase";
import { buildArticle, type BuiltArticle } from "./article";
import type { DraftAsset, DraftRow } from "./draft-row";
import { imageResolver } from "./images";
import { loadLive, loadPreview, loadSharing } from "./preview";
import * as site from "./public";
import { articleMeta, socialUpload } from "./article-schema";
import { toCard, type PublicTaxonomy, type PublishedCardRow, type PublishedRow } from "./published";

// The same post as a draft (what the preview reads) and as the row cms_publish
// makes of it (what the live page reads) has to give the same page.

const id = (kind: string, n: number) => `${kind}0000000-0000-4000-8000-00000000000${n}`;
const [POST, PICKED, SIMILAR, NEVER_LIVE] = [1, 2, 3, 4].map((n) => id("e", n)) as [string, string, string, string];
const [COVER, INLINE, SOCIAL] = [1, 2, 3].map((n) => id("a", n)) as [string, string, string];
const [SAM, ALEX] = [id("b", 1), id("b", 2)];
const [OBS, OVERLAYS] = [id("c", 1), id("c", 2)];
const [ALERTS, AUDIO] = [id("d", 1), id("d", 2)];
const LIVE_SINCE = "2026-10-01T10:00:00+00:00";
const UPDATED = "2026-10-05T10:00:00+00:00";
const TOKEN = "A".repeat(43);

const text = (value: string) => ({ type: "paragraph", content: [{ type: "text", text: value }] });
const heading = (value: string) => ({ type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: value }] });
const image = { type: "image", attrs: { assetId: INLINE, alt: "The OBS window", decorative: false } };
const doc = (...content: Json[]) => ({ type: "doc", content });
const download = { releaseSlug: "letter-blocks", loader: "paper", minecraftVersion: "26.4.1", links: {} };
const NO_ROWS = { links: {}, commands: [], settings: [] };
const stored = { release_slug: "letter-blocks", loader: "paper", minecraft_version: "26.4.1", ...NO_ROWS };

const GUIDE_ONLY = { difficulty: "beginner", estimated_minutes: 10, prerequisites: [{ text: "OBS installed" }] };
const NO_GUIDE = { difficulty: null, estimated_minutes: null, prerequisites: [] };
const TYPES = {
  // Short on purpose: without its related posts the page has another layout.
  blog: { ...NO_GUIDE, body: doc(text("Hello"), image), challenge: null },
  guide: { ...GUIDE_ONLY, body: doc(text("Hello"), heading("Setup"), image), challenge: null },
  challenge: {
    ...NO_GUIDE,
    body: doc(text("Rules"), { type: "challengeDownload", attrs: download }, heading("Commands"), image),
    challenge: stored,
  },
};
type Type = keyof typeof TYPES;

const SECTIONS = [
  { id: id("f", 1), position: 0, title: "First step", anchor: "first-step", body: doc(text("Do this")) },
  { id: id("f", 2), position: 1, title: "Second step", anchor: "second-step", body: doc(image) },
];
const FIELDS = {
  slug: "set-up-alerts",
  title: "Set up alerts",
  excerpt: "Alerts on screen in ten minutes.",
  summary: "Add the alert box.",
  word_count: 420,
  reading_time_minutes: 3,
  seo_title: "Twitch alerts in OBS",
  seo_description: null,
  canonical_url: null,
  noindex: false,
  is_featured: false,
  pinned_rank: null,
};
const file = (key: string, width: number, height: number, alt: string, focus_x = 50, focus_y = 50) => ({
  ...{ key: `cms/${key}`, mime_type: `image/${key.split(".")[1]}` },
  ...{ width, height, alt, focus_x, focus_y },
});
const FILES = {
  [COVER]: file("cover.png", 1600, 900, "The alert box", 20, 80),
  [INLINE]: file("inline.png", 800, 600, ""),
  [SOCIAL]: file("social.webp", 1200, 630, "", 0, 100),
};
const ASSETS: DraftAsset[] = Object.entries(FILES).map(([key, asset]) => ({ id: key, ...asset, is_decorative: false }));
const profile = { bio: null, links: [] };
const TAXONOMY: PublicTaxonomy = {
  authors: {
    [SAM]: { id: SAM, slug: "sam", name: "Sam", roleTitle: "Editor", avatarKey: "cms/sam.png", avatarPosition: "50% 0%", profile },
    [ALEX]: { id: ALEX, slug: "alex", name: "Alex", roleTitle: null, avatarKey: null, profile },
  },
  categories: { [OBS]: { slug: "obs", name: "OBS" }, [OVERLAYS]: { slug: "overlays", name: "Overlays" } },
  tags: { [ALERTS]: { slug: "alerts", name: "Alerts" }, [AUDIO]: { slug: "audio", name: "Audio" } },
};

function publishedRow(type: Type): PublishedRow {
  return {
    ...FIELDS,
    ...TYPES[type],
    content_id: POST,
    type,
    cover: { asset_id: COVER },
    og_image: { asset_id: SOCIAL },
    sections: type === "guide" ? SECTIONS : [],
    assets: Object.fromEntries(Object.entries(FILES).map(([key, asset]) => [key, { ...asset, decorative: false }])),
    author_ids: [SAM, ALEX],
    category_ids: [OBS, OVERLAYS],
    tag_ids: [ALERTS, AUDIO],
    related_ids: [PICKED, NEVER_LIVE],
    primary_category_id: OVERLAYS,
    first_published_at: LIVE_SINCE,
    content_updated_at: UPDATED,
  };
}

// Lists in another order than they were saved in: the database promises none.
function draftRow(type: Type): DraftRow {
  const author = (key: string) => {
    const { slug, name, roleTitle, avatarKey } = TAXONOMY.authors[key]!;
    const avatar = avatarKey ? { key: avatarKey, focus_x: 50, focus_y: 0 } : null;
    return { id: key, slug, name, role_title: roleTitle, deleted_at: null, avatar };
  };
  return {
    ...FIELDS,
    ...TYPES[type],
    id: POST,
    type,
    status: "published",
    cover_asset_id: COVER,
    og_asset_id: SOCIAL,
    primary_category_id: OVERLAYS,
    publish_at: null,
    first_published_at: LIVE_SINCE,
    content_updated_at: UPDATED,
    deleted_at: null,
    lock_version: 7,
    sections: type === "guide" ? [...SECTIONS].reverse() : [],
    credits: [
      { position: 1, author_id: ALEX, author: author(ALEX) },
      { position: 0, author_id: SAM, author: author(SAM) },
    ],
    categories: [OVERLAYS, OBS].map((key) => ({
      category_id: key,
      category: { id: key, ...TAXONOMY.categories[key]! },
    })),
    tags: [AUDIO, ALERTS].map((key) => ({ tag_id: key, tag: { id: key, ...TAXONOMY.tags[key]! } })),
    related: [
      { position: 1, related_id: NEVER_LIVE },
      { position: 0, related_id: PICKED },
    ],
  };
}

const other = (type: Type, content_id: string, title: string): PublishedCardRow => ({
  ...publishedRow(type),
  content_id,
  title,
  slug: title.toLowerCase().replaceAll(" ", "-"),
});

const spies: { mockRestore(): void }[] = [];
let draft: DraftRow;
let purpose = "share";
const cdn = env.NEXT_PUBLIC_CDN_URL;

beforeAll(() => {
  Object.assign(env, { NEXT_PUBLIC_CDN_URL: "https://cdn.example" });
  const lists: Record<Type, PublishedCardRow[]> = {
    blog: [other("blog", SIMILAR, "A similar post"), other("blog", POST, "This one")],
    guide: [other("guide", PICKED, "A picked guide")],
    challenge: [other("challenge", SIMILAR, "Another challenge"), other("challenge", POST, "This one")],
  };
  spies.push(
    spyOn(site, "listPublishedPosts").mockImplementation(async (type) => lists[type]),
    spyOn(site, "listPostsById").mockImplementation(async () => lists.guide),
    spyOn(site, "getPublicTaxonomy").mockImplementation(async () => TAXONOMY),
    spyOn(releases, "getChallengeRelease").mockImplementation(async (slug) => ({
      version: "1.2.0",
      tag: `${slug}/v1.2.0`,
      prerelease: false,
      publishedAt: LIVE_SINCE,
      htmlUrl: "https://github.com/x",
      jar: { name: "x.jar", url: "https://github.com/x.jar", size: 1000 },
    })),
    spyOn(assetQueries, "selectCmsAssetsByIds").mockImplementation(
      (async (_client: unknown, ids: string[]) => ({
        data: ASSETS.filter((asset) => ids.includes(asset.id)),
        error: null,
      })) as never,
    ),
    spyOn(previewQueries, "getCmsPreviewByHash").mockImplementation(
      (async () => ({
        data: {
          id: id("9", 1),
          purpose,
          last_opened_at: null,
          expires_at: "2999-01-01T00:00:00Z",
          revoked_at: null,
          content: draft,
        },
        error: null,
      })) as never,
    ),
  );
});

afterAll(() => {
  for (const spy of spies) spy.mockRestore();
  Object.assign(env, { NEXT_PUBLIC_CDN_URL: cdn });
});

async function html({ article, assets, release }: BuiltArticle): Promise<string> {
  const stream = await renderToReadableStream(
    <ContentArticle data={article} resolveImage={imageResolver(assets)} parentHost="localhost" release={release} />,
  );
  await stream.allReady;
  return new Response(stream).text();
}

async function preview(content: DraftRow) {
  draft = content;
  const result = await loadPreview(TOKEN);
  if (result.state !== "active") throw new Error(result.state);
  return result as typeof result & BuiltArticle;
}

describe("a draft preview", () => {
  it.each([
    ["blog", "Read next"],
    ["guide", "Read next"],
    ["challenge", "More challenges"],
  ] as const)("of a %s is the page readers get, related posts included", async (type, related) => {
    const live = await html(await buildArticle(publishedRow(type), TAXONOMY));
    expect(await html(await preview(draftRow(type)))).toBe(live);
    expect(live).toContain(related);
    expect(live).toContain("cms%2Finline.png");
    // Every cropped picture on the page keeps its focus point: covers, and the author's.
    const cropped = (live.match(/<img[^>]*>/g) ?? []).filter((one) => one.includes("object-cover"));
    expect(cropped).not.toBeEmpty();
    for (const one of cropped)
      expect(one).toContain(`object-position:${one.includes("cover.png") ? "20% 80%" : "50% 0%"}`);
  });

  it("shows an author, category and tag the site's cached list doesn't have yet", async () => {
    spies.push(
      spyOn(site, "getPublicTaxonomy").mockImplementation(async () => ({ authors: {}, categories: {}, tags: {} })),
    );
    const { article } = await preview(draftRow("blog"));
    expect(article.authors.map((author) => author.name)).toEqual(["Sam", "Alex"]);
    expect(article.categories.map((category) => category.name)).toEqual(["Overlays", "OBS"]);
    expect(article.tags).toEqual(["Alerts", "Audio"]);
  });
});

describe("the sharing page of a draft", () => {
  it.each(["blog", "guide", "challenge"] as const)("shows the card, link and search result of a %s as they go live", async (type) => {
    draft = draftRow(type);
    const sharing = await loadSharing(TOKEN);
    if (sharing.state !== "active") throw new Error(sharing.state);
    const live = publishedRow(type);
    const imageUrl = (key: string) => `https://cdn.example/${key}`;
    const siteUrl = (path: string) => `https://site.example${path}`;
    expect(toCard(sharing.row, sharing.taxonomy, imageUrl)).toMatchObject(toCard(live, TAXONOMY, imageUrl));
    expect(articleMeta(sharing.row, siteUrl)).toEqual(articleMeta(live, siteUrl));
    expect(articleMeta(sharing.row, siteUrl)).toMatchObject({ title: "Twitch alerts in OBS", description: FIELDS.excerpt });
    expect(socialUpload(sharing.row)).toEqual({ key: "cms/social.webp", position: "0% 100%", fits: false });
  });

  it("works for a draft that has nothing yet", async () => {
    const empty = { title: "", slug: "", excerpt: null, summary: null, seo_title: null, body: doc() };
    draft = { ...draftRow("blog"), ...empty, cover_asset_id: null, og_asset_id: null, credits: [], categories: [] };
    const sharing = await loadSharing(TOKEN);
    if (sharing.state !== "active") throw new Error(sharing.state);
    expect(toCard(sharing.row, sharing.taxonomy, (key) => key)).toMatchObject({ title: "", cover: null, authors: [] });
    expect(socialUpload(sharing.row)).toBeNull();
  });
});

it("says which version of the draft both pages show", async () => {
  draft = draftRow("blog");
  expect(await loadPreview(TOKEN)).toMatchObject({ state: "active", lockVersion: 7 });
  expect(await loadSharing(TOKEN)).toMatchObject({ state: "active", lockVersion: 7 });
});

describe("the live version next to a draft", () => {
  const open = async (type: Type, over: Partial<DraftRow> = {}) => {
    // The draft moved on: another title, and another address.
    draft = { ...draftRow(type), title: "Draft title", slug: "draft-address", ...over };
    return loadLive(TOKEN);
  };
  let slugs: string[] = [];
  beforeEach(() => {
    purpose = "editor";
    slugs = [];
    spies.push(
      spyOn(site, "getPublicTaxonomy").mockImplementation(async () => TAXONOMY),
      spyOn(site, "getPublishedPost").mockImplementation(async (type, slug) => {
        slugs.push(slug);
        return slug === "this-one" ? { ...publishedRow(type as Type), slug } : null;
      }),
    );
  });
  afterEach(() => {
    purpose = "share";
  });

  it.each(["blog", "challenge"] as const)("of a %s is what readers get", async (type) => {
    const live = await open(type);
    if (live.state !== "active") throw new Error(live.state);
    expect(await html(live)).toBe(await html(await buildArticle(publishedRow(type), TAXONOMY)));
    expect(live.article.title).not.toBe("Draft title");
    expect(slugs).toEqual(["this-one"]);
  });

  it("is only there for the editor", async () => {
    purpose = "share";
    expect(await open("blog")).toEqual({ state: "missing" });
  });

  it.each(["draft", "scheduled", "archived"])("isn't there for a post that is %s", async (status) => {
    expect(await open("blog", { status } as never)).toEqual({ state: "missing" });
  });

  it("isn't there when the site doesn't have the post", async () => {
    expect(await open("guide")).toEqual({ state: "missing" });
  });
});

describe("a post in the trash", () => {
  const inTrash = (status = "draft") => ({ ...draftRow("blog"), status, deleted_at: UPDATED }) as DraftRow;
  afterEach(() => {
    purpose = "share";
  });

  it("is still there for the editor, and for nobody else", async () => {
    draft = inTrash();
    purpose = "editor";
    expect((await loadPreview(TOKEN)).state).toBe("active");
    expect((await loadSharing(TOKEN)).state).toBe("active");
    purpose = "share";
    expect(await loadPreview(TOKEN)).toEqual({ state: "missing" });
    expect(await loadSharing(TOKEN)).toEqual({ state: "missing" });
  });
});

describe("a link that doesn't work", () => {
  /** For one lookup, so the other tests keep their link. */
  const answer = (row: object | null) =>
    spyOn(previewQueries, "getCmsPreviewByHash").mockImplementationOnce((async () => ({ data: row, error: null })) as never);
  const link = { id: id("9", 1), purpose: "share", last_opened_at: null, expires_at: "2999-01-01T00:00:00Z", revoked_at: null };

  it.each([
    ["missing", null, {}],
    ["missing", { ...link, content: { ...draftRow("blog"), deleted_at: UPDATED } }, {}],
    ["expired", { ...link, expires_at: "2020-01-01T00:00:00Z", content: draftRow("blog") }, { purpose: "share" }],
    ["revoked", { ...link, revoked_at: UPDATED, content: draftRow("blog") }, { purpose: "share" }],
  ])("is %s on both pages", async (state, row, whose) => {
    answer(row);
    expect(await loadPreview(TOKEN)).toEqual({ state, ...whose } as never);
    answer(row);
    expect(await loadSharing(TOKEN)).toEqual({ state, ...whose } as never);
    expect(await loadSharing("not-a-token")).toEqual({ state: "missing" });
  });
});
