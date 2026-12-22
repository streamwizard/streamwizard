import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { act } from "react";
import { installDom } from "@/lib/test-dom";
import type { PalettePost } from "@/types/cms";
import type { PaletteUser } from "@/types/users";

const dom = await installDom();

const router = { push: mock(), replace: mock(), refresh: mock() };
const realNavigation = await import("next/navigation");
mock.module("next/navigation", () => ({ ...realNavigation, useRouter: () => router }));

const post = (n: number, more: Partial<PalettePost> = {}): PalettePost => ({
  id: `post-${n}`,
  type: "guide",
  status: "draft",
  title: `Post ${n}`,
  match: null,
  ...more,
});
let findPosts: (query: string) => Promise<{ data: PalettePost[] | null; error: string | null }>;
let users: PaletteUser[];
let recent: PalettePost[];
const cms = await import("@/actions/cms/search");
spyOn(cms, "searchPostsForPalette").mockImplementation((query) => findPosts(query));
spyOn(cms, "recentPostsForPalette").mockImplementation(async () => ({ data: recent, error: null }));
spyOn(await import("@/actions/users/search"), "searchUsersForPalette").mockImplementation(async () => ({
  data: users,
  error: null,
}));
spyOn(await import("@/lib/cms/recent-posts"), "readRecentPosts").mockImplementation(() => recent.map(({ id }) => id));
const { CommandPalette } = await import("@/components/layout/command-palette");

const open = async () => {
  await dom.render(<CommandPalette />);
  await dom.click("Search pages, posts, users and tickets");
};
const type = (text: string) =>
  act(async () => {
    const input = document.querySelector<HTMLInputElement>("[cmdk-input]")!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
const groups = () =>
  [...document.querySelectorAll("[cmdk-group]:not([hidden])")].map((group) => [
    group.querySelector("[cmdk-group-heading]")?.textContent,
    ...[...group.querySelectorAll("[cmdk-item]")].map((item) => item.querySelector("span")?.textContent),
  ]);
async function waitFor(done: () => boolean) {
  for (let i = 0; i < 100 && !done(); i++) await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  if (!done()) throw new Error(`still waiting, showing: ${dom.text()}`);
}

beforeEach(() => {
  findPosts = async () => ({ data: [], error: null });
  users = [];
  recent = [];
  router.push.mockClear();
});
afterEach(dom.unmount);
afterAll(async () => {
  mock.restore();
  await dom.restore();
});

test("finds a post by its text, in the search's order and above the users", async () => {
  users = [{ id: "user", name: "Mixer Mia", email: null }];
  findPosts = async () => ({
    data: [post(2, { match: { section: "Audio", snippet: "Open the mixer." } }), post(1), post(3, { title: "Mixer tips" })],
    error: null,
  });
  await open();
  await type("mixer");
  await waitFor(() => dom.text().includes("Mixer Mia"));

  expect(groups().map(([heading]) => heading)).toEqual(["Posts", "Users"]);
  expect([...document.querySelectorAll("[cmdk-item]")].slice(0, 3).map((item) => item.textContent)).toEqual([
    "Post 2In “Audio”: Open the mixer.Guide · Draft",
    "Post 1Guide · Draft",
    "Mixer tipsGuide · Draft",
  ]);
  await act(async () => document.querySelector<HTMLElement>("[cmdk-item]")!.click());
  expect(router.push).toHaveBeenCalledWith("/content/post-2");
});

test("a ticket number stays above posts with that number in them", async () => {
  findPosts = async () => ({ data: [post(1, { title: "123 ideas" })], error: null });
  await open();
  await type("123");
  await waitFor(() => dom.text().includes("123 ideas"));
  expect(groups().map(([heading]) => heading)).toEqual(["Ticket", "Posts"]);
});

test("a search that didn't work doesn't say that nothing matches", async () => {
  findPosts = async () => ({ data: null, error: "Couldn't search posts. Try again?" });
  await open();
  await type("zzz");
  await waitFor(() => dom.text().includes("Couldn't search everything."));
  expect(dom.text()).not.toContain("Nothing matches");

  findPosts = async () => {
    throw new TypeError("Failed to fetch");
  };
  await type("zzzz");
  await waitFor(() => dom.text().includes("Couldn't search everything."));

  findPosts = async () => ({ data: [], error: null });
  await type("zzz");
  await waitFor(() => dom.text().includes("Nothing matches"));
  expect(dom.text()).not.toContain("Couldn't search");
});

test("a slow answer to an older text doesn't replace a newer one", async () => {
  let answerFirst = () => {};
  const asked = mock((query: string) =>
    query === "old"
      ? new Promise<Awaited<ReturnType<typeof findPosts>>>((resolve) => {
          answerFirst = () => resolve({ data: [post(1, { title: "Old answer" })], error: null });
        })
      : Promise.resolve({ data: [post(2, { title: "New answer" })], error: null }),
  );
  findPosts = asked;
  await open();
  await type("old");
  await waitFor(() => asked.mock.calls.length === 1);
  await type("new");
  await waitFor(() => dom.text().includes("New answer"));
  await act(async () => answerFirst());
  expect(dom.text()).not.toContain("Old answer");
});

test("lists the posts opened last until something is typed", async () => {
  recent = [post(4), post(5, { title: " " })];
  await open();
  await waitFor(() => dom.text().includes("Recent posts"));
  expect(groups()[0]).toEqual(["Recent posts", "Post 4", "Untitled guide"]);
  await type("a");
  expect(dom.text()).not.toContain("Recent posts");
});

test("a new post starts with its templates, and publishing isn't offered", async () => {
  await open();
  expect(dom.text()).not.toContain("Publish");
  await type("new guide");
  await act(async () => document.querySelector<HTMLElement>("[cmdk-item]")!.click());
  expect(router.push).toHaveBeenCalledWith("/content?new=guide");
});
