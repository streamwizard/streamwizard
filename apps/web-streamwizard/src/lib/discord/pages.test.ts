import { expect, test } from "bun:test";
import { Glob } from "bun";
import { DISCORD_FEATURES, featuresOn } from "./features";
import { DANGER_PAGE, DISCORD_MODULES, discordServerPath } from "./pages";

const PAGES = new URL("../../app/(protected)/dashboard/discord/[guildId]/", import.meta.url).pathname;
const page = (segment: string) => Bun.file(`${PAGES}${segment ? `${segment}/` : ""}page.tsx`);

test("the links in the sidebar lead to pages that exist", async () => {
  for (const { segment, parts = [] } of [...DISCORD_MODULES, { ...DANGER_PAGE, parts: [] }]) {
    const paths = parts.length > 0 ? parts.map((part) => `${segment}/${part.segment}`) : [segment];
    for (const path of paths) expect([path, await page(path).exists()]).toEqual([path, true]);
  }
  expect(discordServerPath("1", "")).toBe("/dashboard/discord/1");
  expect(discordServerPath("1", "stats")).toBe("/dashboard/discord/1/stats");
});

test("every feature is on a page of the menu, with the name it has there", () => {
  const labels = new Map(DISCORD_MODULES.flatMap(({ segment, label, parts = [] }) => [[segment, label] as const, ...parts.map((part) => [`${segment}/${part.segment}`, part.label] as const)]));
  for (const { page: path, label } of DISCORD_FEATURES) expect([path, labels.get(path)]).toEqual([path, label]);
  // Messages have no switch, so they are no feature.
  for (const { segment } of DISCORD_MODULES) expect([segment, featuresOn(segment).length > 0]).toEqual([segment, segment !== "messages"]);
});

test("every page about one server checks the server itself", async () => {
  // The layout isn't asked again when somebody goes from one page to the next.
  let pages = 0;
  for await (const path of new Glob("**/page.tsx").scan(PAGES)) {
    pages += 1;
    // These two also work for a server that stopped: they say why, and let somebody delete what is saved.
    const checks = ["page.tsx", `${DANGER_PAGE.segment}/page.tsx`].includes(path) ? "await getOwnDiscordServer(" : "await requireDiscordServer(";
    expect([path, (await Bun.file(PAGES + path).text()).includes(checks)]).toEqual([path, true]);
  }
  expect(pages).toBeGreaterThan(0);
});
