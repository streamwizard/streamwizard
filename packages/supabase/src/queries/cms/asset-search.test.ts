import { expect, it } from "bun:test";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { countCmsAssetsWithoutAlt, listCmsAssets } from "./assets";

/** What the request that `ask` makes asks for. */
async function requestOf(ask: (client: ReturnType<typeof createClient<Database>>) => PromiseLike<unknown>) {
  let asked = new URLSearchParams();
  const answer = async (url: string | URL | Request) => {
    asked = new URL(String(url)).searchParams;
    return new Response("[]", { headers: { "content-type": "application/json", "content-range": "*/0" } });
  };
  const client = createClient<Database>("http://localhost", "test", {
    global: { fetch: answer as typeof fetch },
    auth: { persistSession: false },
  });
  await ask(client);
  return asked;
}

/** The search filters of listing with `search`. */
const filtersFor = async (search: string) =>
  (await requestOf((client) => listCmsAssets(client, { search }, 1, 24))).getAll("or");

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

it("lists and counts the same images as missing alt text", async () => {
  const listed = await requestOf((client) => listCmsAssets(client, { needsAlt: true }, 1, 24));
  const counted = await requestOf((client) => countCmsAssetsWithoutAlt(client));
  for (const asked of [listed, counted])
    expect([asked.get("status"), asked.get("alt"), asked.get("is_decorative")]).toEqual(["eq.ready", "eq.", "eq.false"]);
  expect((await requestOf((client) => listCmsAssets(client, {}, 1, 24))).get("alt")).toBeNull();
});
