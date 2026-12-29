import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { SidebarProvider } from "@repo/ui/components/ui/sidebar";
import { DANGER_PAGE, DISCORD_MODULES, type SidebarServer } from "@/lib/discord/pages";

const ONE = "500000000000000021";
const TWO = "500000000000000022";
let pathname = "/dashboard";
const realNavigation = { ...(await import("next/navigation")) };
mock.module("next/navigation", () => ({
  ...realNavigation,
  usePathname: () => pathname,
  useParams: () => ({ guildId: /discord\/(\d+)/.exec(pathname)?.[1] }),
}));
afterAll(() => {
  mock.module("next/navigation", () => realNavigation);
});
const { SidebarDiscord } = await import("./sidebar-discord");

beforeEach(() => {
  pathname = "/dashboard";
});
const server = (guildId: string, isActive = true): SidebarServer => ({ guildId, name: `Server ${guildId.at(-1)}`, iconHash: null, isActive });
const draw = (guildIds: string[], stopped: string[] = []) =>
  renderToStaticMarkup(
    <SidebarProvider>
      <SidebarDiscord servers={[...guildIds.map((id) => server(id)), ...stopped.map((id) => server(id, false))]} />
    </SidebarProvider>,
  );
/** What the first button says, and whether it opens a list. */
const top = (html: string) => {
  const [, tag, inside] = /<(a|button)[^>]*data-sidebar="menu-button"[^>]*>(.*?)<\/\1>/.exec(html)!;
  return [/(Server \d|Your servers)/.exec(inside!)![0], tag === "button" ? "list" : "link"];
};
const links = (html: string) => [...html.matchAll(/href="([^"]+)"/g)].map(([, href]) => href);

test("without a server there is only the way to add one", () => {
  expect(links(draw([]))).toEqual(["/dashboard/discord"]);
  expect(draw([])).not.toContain("Twitch");
});

const at = (page: string) => `/dashboard/discord/${ONE}${page}`;
/** Without the modules that open a menu: those are no page. */
const PAGES = ["", ...DISCORD_MODULES.filter(({ parts }) => !parts).map(({ segment }) => `/${segment}`), `/${DANGER_PAGE.segment}`].map(at);

test("the only server has its pages in view everywhere", () => {
  expect(links(draw([ONE]))).toEqual(PAGES);
});

test("the server the pages are of is on top of them, with a list only when there is more than one", () => {
  expect(top(draw([]))).toEqual(["Your servers", "link"]);
  expect(top(draw([ONE]))).toEqual(["Server 1", "link"]);
  expect(top(draw([ONE, TWO]))).toEqual(["Server 1", "list"]);
  // The way to the overview is in the list then.
  expect(links(draw([ONE, TWO]))).toEqual(PAGES.slice(1));
  pathname = `/dashboard/discord/${TWO}`;
  expect(top(draw([ONE, TWO]))).toEqual(["Server 2", "list"]);
  expect(new Set(links(draw([ONE, TWO])).map((href) => href!.split("/")[3]))).toEqual(new Set([TWO]));
});

test("a server that stopped is only named while it is on the screen, and never gets the links of another one", () => {
  expect(top(draw([ONE], [TWO]))).toEqual(["Server 1", "link"]);
  expect(top(draw([], [TWO]))).toEqual(["Your servers", "link"]);
  pathname = `/dashboard/discord/${TWO}`;
  expect(top(draw([ONE], [TWO]))).toEqual(["Server 2", "list"]);
  expect(links(draw([ONE], [TWO]))).toEqual([]);
  expect(links(draw([], [TWO]))).toEqual([pathname]);
  // Not theirs at all.
  expect(top(draw([ONE]))).toEqual(["Your servers", "link"]);
  expect(links(draw([ONE]))).toEqual(["/dashboard/discord"]);
});

test("a module with parts is a button, and its parts are there while it is open", () => {
  for (const { segment, parts = [] } of DISCORD_MODULES) {
    const partLinks = parts.map((part) => at(`/${segment}/${part.segment}`));
    for (const page of partLinks) {
      pathname = page;
      expect(links(draw([ONE])).sort()).toEqual([...PAGES, ...partLinks].sort());
      expect(draw([ONE])).toMatch(/<button[^>]*aria-expanded="true"/);
    }
  }
});

test("the open page is marked, and nothing else", () => {
  const active = (html: string) => [...html.matchAll(/<(?:a|button)[^>]*data-active="true"[^>]*>/g)].map(([tag]) => /href="([^"]+)"/.exec(tag)?.[1] ?? "a button");
  const parts = DISCORD_MODULES.flatMap(({ segment, parts: list = [] }) => list.map((part) => at(`/${segment}/${part.segment}`)));
  for (const page of [...PAGES, ...parts]) {
    pathname = page;
    expect(active(draw([ONE]))).toEqual([page]);
  }
  // One message is still in Messages.
  pathname = at("/messages/22222222-2222-4222-8222-222222222222");
  expect(active(draw([ONE]))).toEqual([at("/messages")]);
  // The first set-up of tickets is none of their parts.
  pathname = at("/tickets");
  expect(active(draw([ONE]))).toEqual(["a button"]);
});
