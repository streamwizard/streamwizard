import { afterAll, afterEach, expect, mock, test } from "bun:test";
import type { ContentListFilters, ContentRow } from "@/components/content/content-list-view";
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
  scheduleError: null,
  lateMinutes: null,
  unpublishedChanges: false,
  authors: [],
};

const show = (filters: Partial<ContentListFilters>, rows: ContentRow[] = [row]) =>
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
