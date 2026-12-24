import { describe, expect, it } from "bun:test";
import { PostHogApiError } from "@/lib/posthog-api";
import {
  createContentStatsApi,
  linksQuery,
  postHogReadConfig,
  readingQuery,
} from "@/modules/cms/content-stats/client";

const CONFIG = { host: "https://eu.posthog.test/", projectId: "7", apiKey: "phx_key" };
const A = "aaaaaaaa-0000-4000-8000-000000000001";
const B = "aaaaaaaa-0000-4000-8000-000000000002";

function fakePostHog(answer: () => Response) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchFn = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return answer();
  }) as typeof fetch;
  return { api: createContentStatsApi(CONFIG, fetchFn), calls };
}
const rows = (...results: unknown[]) => Response.json({ columns: [], results });

describe("content stats from PostHog", () => {
  it("sends a HogQL query to the project, with the key and a time limit", async () => {
    const { api, calls } = fakePostHog(() => rows());
    await api.reading([A, B]);

    expect(calls).toHaveLength(1);
    const { url, init } = calls[0]!;
    expect(url).toBe("https://eu.posthog.test/api/projects/7/query/");
    expect(init.method).toBe("POST");
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer phx_key");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(String(init.body)).query).toEqual({ kind: "HogQLQuery", query: readingQuery([A, B]) });
  });

  it("reads the rows by their place in the SELECT", async () => {
    const reading = fakePostHog(() => rows([A, 120, 90, 31, 74], [B, 3, 3, 0, null]));
    expect(await reading.api.reading([A, B])).toEqual([
      { contentId: A, views: 120, readers: 90, finished: 31, readSeconds: 74 },
      { contentId: B, views: 3, readers: 3, finished: 0, readSeconds: null },
    ]);

    const links = fakePostHog(() => rows([A, "internal", "/pricing", 9], [A, "external", "obsproject.com", 4]));
    expect(await links.api.links([A])).toEqual([
      { contentId: A, link: { type: "internal", target: "/pricing", clicks: 9 } },
      { contentId: A, link: { type: "external", target: "obsproject.com", clicks: 4 } },
    ]);
  });

  it("asks for totals per post only, never for a list of readers", () => {
    for (const query of [readingQuery([A]), linksQuery([A])]) {
      expect(query.slice(0, query.indexOf("FROM"))).not.toMatch(/person|distinct_id|session|email|ip\b/);
      expect(query).toMatch(/LIMIT \d+$/);
    }
  });

  // Seen in PostHog: without cookies the reading time can get another id than its view.
  it("counts reading time that came in under another id than the view", () => {
    const query = readingQuery([A]);
    expect(query).toContain("countIf(day_views > 0) AS readers");
    expect(query).toContain("countIf(day_views > 0 AND depth >= 75) AS finished");
    expect(query).not.toContain("WHERE day_views");
  });

  it("puts nothing in the query that isn't an id", () => {
    const query = readingQuery([A, "x') OR 1=1 --"]);
    expect(query).toContain(`IN ('${A}')`);
    expect(query).not.toContain("1=1");
  });

  it("doesn't ask when there are no posts", async () => {
    const { api, calls } = fakePostHog(() => rows());
    expect([await api.reading([]), await api.links([])]).toEqual([[], []]);
    expect(calls).toEqual([]);
  });

  it("names only the status when PostHog refuses", async () => {
    const { api } = fakePostHog(() => Response.json({ detail: "key phx_key lacks query:read" }, { status: 403 }));
    const error = await api.reading([A]).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(PostHogApiError);
    expect(String(error)).toContain("403");
    expect(String(error)).not.toContain("phx_key");
  });

  it("refuses an answer it doesn't understand", async () => {
    const answers = [
      rows(["not an id", 1, 1, 0, null]),
      rows([A, -1, 1, 0, null]),
      rows([A, "many", 1, 0, null]),
      // PostHog still working on it.
      Response.json({ query_status: { complete: false }, results: null }),
    ];
    for (const answer of answers) await expect(fakePostHog(() => answer).api.reading([A])).rejects.toThrow();
    await expect(fakePostHog(() => rows([A, "script", "x", 1])).api.links([A])).rejects.toThrow();
  });

  it("is off until both the project and the key to read it with are set", () => {
    const env = { POSTHOG_API_HOST: CONFIG.host, POSTHOG_PROJECT_ID: "7", POSTHOG_READ_API_KEY: "phx_key" };
    expect(postHogReadConfig(env)).toEqual(CONFIG);
    expect(postHogReadConfig({ ...env, POSTHOG_READ_API_KEY: undefined })).toBeNull();
    expect(postHogReadConfig({ ...env, POSTHOG_PROJECT_ID: undefined })).toBeNull();
  });
});
