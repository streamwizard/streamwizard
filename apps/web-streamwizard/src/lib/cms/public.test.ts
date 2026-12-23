import { afterAll, beforeAll, beforeEach, describe, expect, it, spyOn } from "bun:test";

// The real cached reads, with a cache and a database of our own under them.
// Every cache entry is a file on the server's disk.

process.env.SUPABASE_URL ??= "https://db.example";
process.env.SUPABASE_PUBLIC_KEY ??= "test-public-key";
const { getCurrentSlug, getPublishedPost } = await import("./public");

type Row = Record<string, unknown>;
const post = (slug: string): Row => ({ content_id: `id-${slug}`, type: "blog", slug, title: slug, assets: {}, cover: null });
let live: Row[] = [];
let moved: Row[] = [];
let reads = 0;

function answer(url: URL): Row[] {
  reads++;
  const wants = [...url.searchParams].filter(([, value]) => value.startsWith("eq."));
  const rows = url.pathname.endsWith("/cms_slug_redirects") ? moved : live;
  return rows.filter((row) => wants.every(([column, value]) => row[column] === value.slice(3)));
}

const entries = new Map<string, unknown>();
const scope = globalThis as { __incrementalCache?: unknown };
const before = scope.__incrementalCache;
let request: { mockRestore(): void };
beforeAll(() => {
  scope.__incrementalCache = {
    generateSimpleCacheKey: async (key: string) => key,
    get: async (key: string) => (entries.has(key) ? { isStale: false, value: entries.get(key) } : null),
    set: async (key: string, value: unknown) => void entries.set(key, value),
  };
  request = spyOn(globalThis, "fetch").mockImplementation((async (input: RequestInfo | URL, init?: RequestInit) =>
    Response.json(answer(new URL(new Request(input, init).url)))) as typeof fetch);
});
afterAll(() => {
  scope.__incrementalCache = before;
  request.mockRestore();
});
beforeEach(() => {
  live = [post("first")];
  moved = [];
  entries.clear();
  reads = 0;
});

describe("a post's address", () => {
  it("keeps a live post: the second visitor costs no read", async () => {
    expect((await getPublishedPost("blog", "first"))?.title).toBe("first");
    const before = reads;
    expect((await getPublishedPost("blog", "first"))?.title).toBe("first");
    expect(reads).toBe(before);
  });

  it("stores nothing for 1,000 addresses that don't exist", async () => {
    await getPublishedPost("blog", "first");
    const stored = entries.size;
    for (let n = 0; n < 1000; n++) {
      expect(await getPublishedPost("blog", `made-up-${n}`)).toBeNull();
      expect(await getCurrentSlug("blog", `made-up-${n}`)).toBeNull();
    }
    expect(entries.size).toBe(stored);
  });

  it("finds a post that is newer than the stored list", async () => {
    await getPublishedPost("blog", "first");
    live.push(post("second"));
    expect((await getPublishedPost("blog", "second"))?.title).toBe("second");
  });

  it("knows where a post that moved lives now", async () => {
    moved = [{ type: "blog", old_slug: "old", content_id: "id-first" }];
    expect(await getCurrentSlug("blog", "old")).toBe("first");
    expect(await getCurrentSlug("guide", "old")).toBeNull();
  });
});
