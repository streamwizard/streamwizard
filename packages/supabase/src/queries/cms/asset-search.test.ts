import { expect, it } from "bun:test";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { listCmsAssets } from "./assets";

/** The search filters of the request that listing with `search` makes. */
async function filtersFor(search: string): Promise<string[]> {
  let filters: string[] = [];
  const answer = async (url: string | URL | Request) => {
    filters = new URL(String(url)).searchParams.getAll("or");
    return new Response("[]", { headers: { "content-type": "application/json", "content-range": "*/0" } });
  };
  const client = createClient<Database>("http://localhost", "test", {
    global: { fetch: answer as typeof fetch },
    auth: { persistSession: false },
  });
  await listCmsAssets(client, { search }, 1, 24);
  return filters;
}

const inNameOrAlt = (word: string) => `(original_name.ilike.%${word}%,alt.ilike.%${word}%)`;

// PostgREST joins several `or` filters with AND.
it("asks for every word, in the original file name or the alt text", async () => {
  expect(await filtersFor("obs settings")).toEqual(["obs", "settings"].map(inNameOrAlt));
  expect(await filtersFor("  OBS-settings.png ")).toEqual(["OBS", "settings", "png"].map(inNameOrAlt));
});

it("finds an accent however it is typed", async () => {
  expect(await filtersFor("re\u0301glages")).toEqual([inNameOrAlt("r\u00e9glages")]);
});

it("keeps signs out of the filter", async () => {
  expect(await filtersFor('100%_a,b)."c\\*')).toEqual(["100", "a", "b", "c"].map(inNameOrAlt));
  expect(await filtersFor("% , ()")).toEqual([]);
});
