import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { installDom } from "@/lib/test-dom";

const dom = await installDom();
const navigation = { ...(await import("next/navigation")) };
const refresh = mock(() => {});
const router = { refresh };
mock.module("next/navigation", () => ({ ...navigation, useRouter: () => router }));
// Every timer of the page runs a thousand times as fast.
const realSetTimeout = globalThis.setTimeout;
const realSetInterval = globalThis.setInterval;
spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms = 0) => realSetTimeout(run, ms / 1000)) as typeof setTimeout);
spyOn(globalThis, "setInterval").mockImplementation(((run: () => void, ms = 0) => realSetInterval(run, ms / 1000)) as typeof setInterval);

const { AutoRefresh } = await import("./auto-refresh");
const { NotUpToDate } = await import("@/components/layout/not-up-to-date");
const page = (version: string, complete = true) =>
  dom.render(
    <>
      <NotUpToDate />
      <AutoRefresh renderedAt={version} complete={complete} />
    </>,
  );

beforeEach(() => refresh.mockClear());
afterEach(dom.unmount);
afterAll(async () => {
  mock.module("next/navigation", () => navigation);
  mock.restore();
  await dom.restore();
});

test("a page that keeps getting new versions is up to date", async () => {
  await page("1");
  await dom.until(() => refresh.mock.calls.length > 0);
  await page("2");
  expect(dom.text()).toBe("");
});

test("a page whose refresh never arrives isn't up to date, until the next version", async () => {
  await page("1");
  await dom.until(() => dom.text() === "Not up to date");
  expect(refresh).toHaveBeenCalled();
  await page("2");
  expect(dom.text()).toBe("");
});

test("a version that misses a source isn't up to date", async () => {
  await page("1", false);
  expect(dom.text()).toBe("Not up to date");
  await page("2");
  expect(dom.text()).toBe("");
});
