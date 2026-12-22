import { describe, expect, it } from "bun:test";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { searchCmsContent } from "./search";

type Match = { id: string; section_title: string | null; snippet: string | null; score: number; total: number };

/** A real client that answers the search and the list request itself. */
function fakeClient(matches: Match[], rows: { id: string; title: string }[], failing?: "rpc" | "rows") {
  const requests: { path: string; params: URLSearchParams; body: unknown }[] = [];
  const answer = async (url: string | URL | Request, init?: RequestInit) => {
    const { pathname, searchParams } = new URL(String(url));
    requests.push({ path: pathname, params: searchParams, body: init?.body ? JSON.parse(String(init.body)) : null });
    const isSearch = pathname.endsWith("/rpc/cms_search_content");
    if (failing === (isSearch ? "rpc" : "rows")) return Response.json({ message: "no" }, { status: 500 });
    return Response.json(isSearch ? matches : rows);
  };
  const client = createClient<Database>("http://localhost", "test", {
    global: { fetch: answer as typeof fetch },
    auth: { persistSession: false },
  });
  return { client, requests };
}

const match = (id: string, snippet: string | null = null, total = 7): Match => ({
  id,
  section_title: null,
  snippet,
  score: 1,
  total,
});

describe("searchCmsContent", () => {
  it("sends what was typed as it is, with the filters and the page", async () => {
    const { client, requests } = fakeClient([], []);
    await searchCmsContent(client, { search: "100%, (x_y)", type: "guide", trash: true }, 3, 25);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.body).toEqual({
      p_query: "100%, (x_y)",
      p_type: "guide",
      p_trash: true,
      p_sort: "relevance",
      p_limit: 25,
      p_offset: 50,
    });
  });

  it("keeps the order of the search and adds where it matched", async () => {
    const { client } = fakeClient(
      [match("b", "around it"), match("a"), match("gone")],
      [
        { id: "a", title: "A" },
        { id: "b", title: "B" },
      ],
    );
    const { data, count } = await searchCmsContent(client, { search: "x" }, 1, 25);
    expect(data.map((row) => [row.title, row.snippet])).toEqual([
      ["B", "around it"],
      ["A", null],
    ]);
    expect(count).toBe(7);
  });

  it("has no count on a page without matches, so the caller looks for the last page", async () => {
    const { data, count, error } = await searchCmsContent(fakeClient([], []).client, { search: "x" }, 9, 25);
    expect({ data, count, error }).toEqual({ data: [], count: null, error: null });
  });

  it("passes on an error from either request", async () => {
    for (const failing of ["rpc", "rows"] as const) {
      const { error } = await searchCmsContent(fakeClient([match("a")], [], failing).client, { search: "x" }, 1, 25);
      expect(error?.message).toBe("no");
    }
  });
});
