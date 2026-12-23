import { afterAll, afterEach, expect, mock, spyOn, test } from "bun:test";
import { toast } from "sonner";
import type { ContentListFilters, ContentRow } from "@/components/content/content-list-view";
import type { Counted } from "@/lib/cms/post-stats";
import { installDom } from "@/lib/test-dom";

const dom = await installDom();
const router = { push: mock(), replace: mock(), refresh: mock() };
const realNavigation = await import("next/navigation");
mock.module("next/navigation", () => ({ ...realNavigation, useRouter: () => router }));
const { ContentListView } = await import("@/components/content/content-list-view");

const row: ContentRow = {
  id: "post",
  type: "guide",
  status: "draft",
  review: { state: "none", reviewedAt: null, outdated: false },
  title: "Mixer",
  slug: "mixer",
  match: null,
  updatedAt: "2026-12-22T10:00:00+00:00",
  publishAt: null,
  planned: false,
  scheduleError: null,
  lateMinutes: null,
  unpublishedChanges: false,
  authors: [],
  reading: null,
};

const show = (
  filters: Partial<ContentListFilters>,
  rows: ContentRow[] = [row],
  viewsCounted: Counted | null = null,
  startNew?: ContentRow["type"],
) =>
  dom.render(
    <ContentListView
      rows={rows}
      total={rows.length}
      page={1}
      pageSize={25}
      filters={{ sort: "updated", trash: false, ...filters }}
      authors={[]}
      categories={[]}
      myAuthorId={null}
      viewsCounted={viewsCounted}
      startNew={startNew}
    />,
  );
const sortMenu = () => document.querySelector<HTMLSelectElement>('select[name="sort"]')!;

afterEach(dom.unmount);
afterAll(dom.restore);

test("a search moves the sort menu to the best match, and back", async () => {
  await show({});
  expect(sortMenu().selectedOptions[0]?.textContent).toBe("Last edited");
  await show({ search: "mixer", sort: "relevance" });
  expect(sortMenu().selectedOptions[0]?.textContent).toBe("Best match");
  await show({});
  expect(sortMenu().selectedOptions[0]?.textContent).toBe("Last edited");
});

test("a post in the trash can be opened, and restored from the list", async () => {
  const restore = spyOn(await import("@/actions/cms/content"), "untrashContentAction").mockImplementation(async () => ({ error: null }));
  await show({ trash: true });
  expect(document.querySelector('a[href="/content/post"]')).not.toBeNull();
  await dom.click("Restore");
  expect([restore.mock.calls, router.refresh.mock.calls.length]).toEqual([[["post"]], 1]);
  restore.mockRestore();
});

test("a new post that couldn't be filled in opens, and says so", async () => {
  const create = spyOn(await import("@/actions/cms/content"), "createContentAction");
  create.mockImplementation(async () => ({ error: null, id: "new", note: "The template may be missing." }));
  const warning = spyOn(toast, "warning").mockImplementation(() => 1);
  await show({}, [], null, "blog");
  await dom.click("BlankStart from nothing.");
  expect(router.replace.mock.calls).toEqual([["/content/new"]]);
  expect(warning.mock.calls.map(([words]) => words)).toEqual(["The template may be missing."]);
  create.mockRestore();
  warning.mockRestore();
});

test("a result shows the guide section and the text it was found in", async () => {
  await show({ search: "noise", sort: "relevance" }, [
    { ...row, match: { section: "Audio settings", snippet: "Add the noise filter." } },
  ]);
  expect(dom.text()).toContain("In “Audio settings”: Add the noise filter.");
});

test("a view's link moves the filters, over what was picked in them before", async () => {
  const field = (name: string) => document.querySelector<HTMLSelectElement>(`form [name="${name}"]`)!;
  await show({});
  field("type").value = "guide";
  field("q").value = "half a sea";

  await show({ status: "scheduled" });
  expect(["q", "type", "status"].map((name) => field(name).value)).toEqual(["", "", "scheduled"]);
  await show({ status: "changed" });
  expect(field("status").selectedOptions[0]?.textContent).toBe("Changed since publish");
});

test("shows how often a post was read, and since when that isn't kept up", async () => {
  const read = { ...row, reading: { views: 1240, finished: "31%" } };
  const cell = () => [...document.querySelectorAll("tbody td")].map((td) => td.textContent);
  const at = "2026-12-28T04:00:00+00:00";
  await show({}, [read], { at, late: false });
  expect(cell()).toContain("1,24031% got to 75%");
  expect([...document.querySelectorAll("time")].map((time) => time.dateTime)).toContain(at);
  expect(dom.text()).not.toContain("hasn't worked");

  await show({}, [read], { at, late: true });
  expect(dom.text()).toContain("The daily count of views hasn't worked lately.");
  await show({}, [row]);
  expect(cell()).toContain("–");
  expect(dom.text()).not.toContain("Views counted");
});

test("a live post with a planned update says so, and when", async () => {
  await show({}, [{ ...row, status: "published", planned: true, publishAt: "2026-12-24T09:00:00+00:00" }]);
  expect(document.body.textContent).toContain("Update planned");
  expect(document.querySelector('time[datetime="2026-12-24T09:00:00+00:00"]')).not.toBeNull();
  await show({}, [{ ...row, status: "published" }]);
  expect(document.body.textContent).not.toContain("Update planned");
});
