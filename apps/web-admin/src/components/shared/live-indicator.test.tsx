import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { SWRConfig } from "swr";
import { installDom } from "@/lib/test-dom";

const dom = await installDom();
let answer: () => Response | Promise<Response>;
spyOn(globalThis, "fetch").mockImplementation((async () => answer()) as unknown as typeof fetch);
// Every timer of the poll runs a thousand times as fast.
const realSetTimeout = globalThis.setTimeout;
spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms = 0) => realSetTimeout(run, ms / 1000)) as typeof setTimeout);

const { LiveIndicator } = await import("./live-indicator");
const { NotUpToDate } = await import("@/components/layout/not-up-to-date");
const { HttpRouteTable } = await import("@/components/http/http-route-table");
const { SupabaseHealthBanner } = await import("@/components/supabase/supabase-health");
const route = (name: string) => ({ route: name, method: "GET", requestCount: 1, avgDurationMs: 5 });
const page = () =>
  dom.render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <NotUpToDate />
      <LiveIndicator />
      <HttpRouteTable initialData={[route("/first")]} />
    </SWRConfig>,
  );

beforeEach(() => {
  answer = () => Response.json({ routeStats: [route("/first")] });
});
afterEach(dom.unmount);
afterAll(async () => {
  mock.restore();
  await dom.restore();
});

test("Live while the requests work", async () => {
  await page();
  answer = () => Response.json({ routeStats: [route("/second")] });
  await dom.until(() => dom.text().includes("/second"));
  expect(dom.text()).toContain("Live");
  expect(dom.text()).not.toContain("Not up to date");
});

for (const [name, failure] of [
  ["a server error", () => Response.json({ error: "down" }, { status: 500 })],
  ["an expired session", () => Response.json({ error: "Unauthorized" }, { status: 401 })],
  ["no connection", () => Promise.reject(new TypeError("Failed to fetch"))],
  ["an answer that misses a source", () => Response.json({ routeStats: [route("/first")], incomplete: true })],
] as const) {
  test(`never Live after ${name}, and Live again once it works`, async () => {
    answer = failure;
    await page();
    await dom.until(() => dom.text().includes("Not up to date"));
    expect(dom.text()).not.toContain("Live");
    // The numbers from before the failure stay on screen.
    expect(dom.text()).toContain("/first");

    answer = () => Response.json({ routeStats: [route("/back")] });
    await dom.until(() => dom.text().includes("Live"));
    expect(dom.text()).toContain("/back");
    expect(dom.text()).not.toContain("Not up to date");
  });
}

test("a page the server couldn't fill isn't Live while it waits for its first answer", async () => {
  answer = () => new Promise(() => {});
  await dom.render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <LiveIndicator />
      <SupabaseHealthBanner initialSnapshot={null} incomplete />
    </SWRConfig>,
  );
  expect(dom.text()).toContain("Not up to date");
  expect(dom.text()).not.toContain("Live");
});

test("a page left behind doesn't hold the next one back", async () => {
  answer = () => Response.json({}, { status: 500 });
  await page();
  await dom.until(() => dom.text().includes("Not up to date"));
  await dom.unmount();
  await dom.render(<LiveIndicator />);
  expect(dom.text()).toContain("Live");
});
