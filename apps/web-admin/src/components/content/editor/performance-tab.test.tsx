import { afterAll, afterEach, expect, test } from "bun:test";
import type { PostStats } from "@/lib/cms/post-stats";
import { installDom } from "@/lib/test-dom";

const dom = await installDom();
const { PerformanceTab } = await import("./performance-tab");

afterEach(dom.unmount);
afterAll(dom.restore);

const stats: PostStats = {
  views: 1240,
  readers: 900,
  finished: 279,
  readSeconds: 74,
  topLinks: [{ type: "internal", target: "/pricing", clicks: 5 }],
  counted: { at: "2026-12-28T04:00:00+00:00", late: false },
};

test("shows the numbers, the links and when they were counted", async () => {
  await dom.render(<PerformanceTab stats={stats} />);
  for (const text of ["1,240", "900", "31%", "1 min 14 sec", "/pricing", "last 30 days"]) {
    expect(dom.text()).toContain(text);
  }
  expect(document.querySelector("time")!.getAttribute("datetime")).toBe(stats.counted.at);
  expect(dom.text()).not.toContain("hasn't worked");
});

test("says so when the daily count stopped, and keeps the last numbers", async () => {
  await dom.render(<PerformanceTab stats={{ ...stats, counted: { ...stats.counted, late: true } }} />);
  expect(dom.text()).toContain("The daily count hasn't worked lately.");
  expect(dom.text()).toContain("1,240");
});

test("a post nobody read has no share and no reading time", async () => {
  await dom.render(
    <PerformanceTab stats={{ ...stats, views: 0, readers: 0, finished: 0, readSeconds: null, topLinks: [] }} />,
  );
  expect([...document.querySelectorAll("dd")].filter((dd) => dd.textContent === "–")).toHaveLength(2);
  expect(dom.text()).toContain("Nobody clicked a link in the text.");
});

test("a post that wasn't counted yet shows no zeros", async () => {
  await dom.render(<PerformanceTab stats={null} />);
  expect(dom.text()).toContain("No numbers yet.");
  expect(document.querySelector("dl")).toBeNull();
});
