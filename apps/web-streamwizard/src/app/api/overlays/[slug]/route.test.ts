import { afterAll, beforeEach, expect, mock, setSystemTime, test } from "bun:test";
import { NextRequest } from "next/server";
import { LEGACY_SLUG_CUTOFF } from "@repo/supabase/overlay-slug";

const SLUG = "main-abcdefgh01234567";
const LEGACY = "main-ab12cd";
const MISSING = "nope-abcdefgh01234567";

let lookups: string[];

/** Answers the scene lookup for the two slugs above; every scene is empty. */
const admin = {
  from: (table: string) => {
    let slug = "";
    const query = {
      select: () => query,
      eq: (column: string, value: string) => {
        if (column === "slug") slug = value;
        return query;
      },
      single: async () => {
        lookups.push(slug);
        const found = slug === SLUG || slug === LEGACY;
        return { data: found ? { id: "s1", name: "Main", slug, width: 1920, height: 1080 } : null, error: null };
      },
      order: async () => ({ data: table === "overlay_items" ? [] : null, error: null }),
    };
    return query;
  },
};

const realAdmin = { ...(await import("@repo/supabase/next/admin")) };
mock.module("@repo/supabase/next/admin", () => ({ ...realAdmin, createAdminClient: () => admin }));
afterAll(() => {
  mock.module("@repo/supabase/next/admin", () => realAdmin);
  setSystemTime();
});

const { GET } = await import("./route");

async function status(slug: string, ip: string): Promise<number> {
  const request = new NextRequest(`https://app.example/api/overlays/${slug}`, { headers: { "cf-connecting-ip": ip } });
  return (await GET(request, { params: Promise.resolve({ slug }) })).status;
}

beforeEach(() => {
  lookups = [];
  setSystemTime(new Date(LEGACY_SLUG_CUTOFF.getTime() - 1000));
});

test("an active slug is served, an unknown one is not found", async () => {
  expect(await status(SLUG, "192.0.2.1")).toBe(200);
  expect(await status(MISSING, "192.0.2.1")).toBe(404);
});

test("after 30 misses an address gets not found without a query, others are still served", async () => {
  for (let i = 0; i < 30; i++) expect(await status(MISSING, "192.0.2.2")).toBe(404);
  expect(lookups).toHaveLength(30);
  expect(await status(SLUG, "192.0.2.2")).toBe(404);
  expect(lookups).toHaveLength(30);
  expect(await status(SLUG, "192.0.2.3")).toBe(200);
});

test("a legacy slug is served until the cutoff, then counts as a miss without a query", async () => {
  expect(await status(LEGACY, "192.0.2.4")).toBe(200);

  setSystemTime(LEGACY_SLUG_CUTOFF);
  lookups = [];
  for (let i = 0; i < 30; i++) expect(await status(LEGACY, "192.0.2.4")).toBe(404);
  expect(lookups).toEqual([]);
  expect(await status(SLUG, "192.0.2.4")).toBe(404);
});
