import { afterAll, beforeEach, expect, spyOn, test } from "bun:test";
import { refreshSite } from "./refresh-site";

const SITE = { url: "https://site.test", secret: "test" };
const fetched = spyOn(globalThis, "fetch");
beforeEach(() => {
  fetched.mockReset();
  fetched.mockResolvedValue(new Response("{}"));
});
afterAll(() => fetched.mockRestore());

test("sends the tags and changed pages with the shared secret", async () => {
  expect(await refreshSite(SITE, { tags: ["cms:sitemap"], mode: "immediate", indexNow: ["/blog"] })).toBe("confirmed");
  const [url, init] = fetched.mock.calls[0]!;
  expect(String(url)).toBe("https://site.test/api/revalidate");
  expect(new Headers(init?.headers).get("authorization")).toBe("Bearer test");
  expect(JSON.parse(String(init?.body))).toEqual({ tags: ["cms:sitemap"], mode: "immediate", indexNow: ["/blog"] });
});

test("throws when the site refuses or can't be reached", async () => {
  fetched.mockResolvedValue(new Response("", { status: 503 }));
  await expect(refreshSite(SITE, { tags: ["cms:sitemap"], mode: "stale" })).rejects.toThrow("revalidate answered 503");
  fetched.mockRejectedValue(new Error("no route"));
  await expect(refreshSite(SITE, { tags: ["cms:sitemap"], mode: "stale" })).rejects.toThrow("no route");
});

test("calls nobody when this environment has no site", async () => {
  expect(await refreshSite({ ...SITE, url: undefined }, { tags: ["cms:sitemap"], mode: "stale" })).toBe("no_site");
  expect(await refreshSite({ ...SITE, secret: undefined }, { tags: ["cms:sitemap"], mode: "stale" })).toBe("no_site");
  expect(fetched).not.toHaveBeenCalled();
});
