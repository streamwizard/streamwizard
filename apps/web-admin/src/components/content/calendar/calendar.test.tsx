import { afterAll, afterEach, beforeAll, expect, setSystemTime, test } from "bun:test";
import { renderToString } from "react-dom/server";
import type { CalendarEntry } from "@/lib/cms/calendar/entries";
import type { ScheduleProblem } from "@/lib/cms/calendar/load-calendar";
import { installDom } from "@/lib/test-dom";

const HOME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;
const dom = await installDom();
const { CalendarDays } = await import("./calendar-days");
const { ScheduleProblems } = await import("./schedule-problems");

const NOW = "2026-10-20T19:00:00Z";

beforeAll(() => {
  process.env.TZ = "Asia/Kathmandu";
  // A date from another year is written with its year.
  setSystemTime(new Date(NOW));
});
afterEach(dom.unmount);
afterAll(async () => {
  setSystemTime();
  process.env.TZ = HOME_ZONE;
  await dom.restore();
});

const entry = (id: string, at: string, more: Partial<CalendarEntry> = {}): CalendarEntry => ({
  id,
  type: "blog",
  title: `Post ${id}`,
  kind: "scheduled",
  at,
  lateMinutes: null,
  reason: null,
  ...more,
});
// 23:55 on the 21st and 00:10 on the 22nd in Kathmandu, both the 21st in UTC.
const entries = [entry("before", "2026-10-21T18:10:00Z"), entry("after", "2026-10-21T18:25:00Z", { kind: "planned" })];

const days = () =>
  [...document.querySelectorAll("h3")].map((heading) => [
    heading.textContent,
    [...heading.parentElement!.querySelectorAll("li")].map((line) => line.textContent),
  ]);
const link = (name: string) => [...document.querySelectorAll("a")].find((one) => one.textContent === name)?.getAttribute("href");

test("the server writes no day and no post, only space for them", () => {
  const html = renderToString(<CalendarDays entries={entries} from="2026-10-20" now={NOW} />);
  expect(html).toContain("aria-hidden");
  expect(html.replace(/<[^>]*>/g, "")).toBe("");
});

test("every post is on its day in the zone of who looks, and opens the editor", async () => {
  await dom.render(<CalendarDays entries={entries} from={null} now={NOW} />);
  // For the server it is still the 20th.
  expect(days()).toEqual([
    ["Today · Wednesday 21 October", ["23:55Post beforeBlogScheduled"]],
    ["Tomorrow · Thursday 22 October", ["00:10Post afterBlogUpdate planned"]],
  ]);
  expect(link("Post after")).toBe("/content/after");
  expect(dom.text()).toContain("In your time zone, Asia/K");
});

test("earlier and later go by four weeks, and back to the plain address", async () => {
  await dom.render(<CalendarDays entries={[]} from={null} now={NOW} />);
  expect([link("Earlier"), link("Today"), link("Later")]).toEqual([
    "/content/calendar?from=2026-09-23",
    undefined,
    "/content/calendar?from=2026-11-18",
  ]);
  expect(dom.text()).toContain("Nothing planned");
  await dom.render(<CalendarDays entries={[]} from="2026-09-23" now={NOW} />);
  expect([link("Today"), link("Later")]).toEqual(["/content/calendar", "/content/calendar"]);
  expect(dom.text()).toContain("Nothing went live");
});

test("a failed and a late post say so on their day", async () => {
  await dom.render(
    <CalendarDays
      entries={[entry("late", "2026-10-20T18:20:00Z", { lateMinutes: 40 }), entry("failed", "2026-10-20T18:30:00Z", { kind: "failed", reason: "Its slug." })]}
      from={null}
      now={NOW}
    />,
  );
  expect(days()[0]![1]).toEqual(["00:05Post lateBlogScheduledShould have gone live 40 minutes ago", "00:15Post failedBlogSchedule failed"]);
});

test("the list of problems says what happened to each, and is gone without any", async () => {
  const problem: ScheduleProblem = {
    id: "a",
    type: "blog",
    title: "First",
    live: false,
    due: "2026-10-20T18:30:00Z",
    notice: { kind: "failed", missedAt: "2026-10-20T18:30:00Z", reason: "Its slug is taken." },
  };
  await dom.render(
    <ScheduleProblems
      problems={[problem, { ...problem, id: "b", title: "Second", live: true, notice: { kind: "late", minutes: 12, retrying: true } }]}
    />,
  );
  expect([...document.querySelectorAll("li p")].map((line) => line.textContent?.replace("Wed,", "Wed"))).toEqual([
    "This didn't go live on Wed 21 Oct, 00:15. It's a draft again. Its slug is taken.",
    "The planned update should have gone live 12 minutes ago. Something went wrong on our side, so we're trying again. You don't have to do anything.",
  ]);
  expect(link("Second")).toBe("/content/b");
  await dom.render(<ScheduleProblems problems={[]} />);
  expect(dom.text()).toBe("");
});
