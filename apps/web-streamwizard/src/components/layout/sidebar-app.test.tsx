import { afterAll, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { SidebarProvider } from "@repo/ui/components/ui/sidebar";

const real = {
  navigation: { ...(await import("next/navigation")) },
  clips: { ...(await import("./sidebar-clips")) },
};
mock.module("next/navigation", () => ({ ...real.navigation, usePathname: () => "/dashboard/clips", useParams: () => ({}) }));
// Has folder dialogs around it, which the menu itself doesn't need.
mock.module("./sidebar-clips", () => ({ ...real.clips, default: () => null }));
afterAll(() => {
  mock.module("next/navigation", () => real.navigation);
  mock.module("./sidebar-clips", () => real.clips);
});
const { AppSidebar } = await import("./sidebar-app");

const links = (showsStreamStats: boolean) => {
  const html = renderToStaticMarkup(
    <SidebarProvider>
      <AppSidebar user={{ id: "user-1", user_metadata: { nickname: "modmaya", name: "modmaya", full_name: "modmaya" } } as never} folders={[]} folderClipCounts={{}} showsStreamStats={showsStreamStats} />
    </SidebarProvider>,
  );
  return [...html.matchAll(/href="([^"]+)"/g)].map(([, href]) => href);
};

test("the menu has no way to the analytics page for someone who turned their stream stats off, and keeps the rest", () => {
  const all = links(true);
  expect(all).toContain("/dashboard");
  expect(links(false)).toEqual(all.filter((href) => href !== "/dashboard"));
  expect(links(false)).toContain("/dashboard/vods");
});
