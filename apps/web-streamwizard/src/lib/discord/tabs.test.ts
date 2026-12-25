import { describe, expect, test } from "bun:test";
import { Glob } from "bun";
import { DISCORD_FEATURES } from "./features";
import { DISCORD_TABS, discordServerPath } from "./tabs";

const PAGES = new URL("../../app/(protected)/dashboard/discord/[guildId]/", import.meta.url).pathname;
const page = (segment: string) => Bun.file(`${PAGES}${segment ? `${segment}/` : ""}page.tsx`);

describe("the tabs of a server", () => {
  test("lead to pages that exist", async () => {
    for (const { segment } of DISCORD_TABS) expect([segment, await page(segment).exists()]).toEqual([segment, true]);
    expect(discordServerPath("1", "")).toBe("/dashboard/discord/1");
    expect(discordServerPath("1", "alerts")).toBe("/dashboard/discord/1/alerts");
  });

  test("hold every page a feature links to, or the page it is under", async () => {
    const segments = DISCORD_TABS.map(({ segment }) => segment);
    for (const { tab } of DISCORD_FEATURES) {
      if (!tab) continue;
      expect(segments).toContain(tab.split("/")[0]!);
      expect([tab, await page(tab).exists()]).toEqual([tab, true]);
    }
  });
});

test("every page about one server checks the server itself", async () => {
  // The layout isn't asked again when somebody goes from one tab to the next.
  let pages = 0;
  for await (const path of new Glob("**/page.tsx").scan(PAGES)) {
    pages += 1;
    const checks = path === "page.tsx" ? "await getOwnDiscordServer(" : "await requireDiscordServer(";
    expect([path, (await Bun.file(PAGES + path).text()).includes(checks)]).toEqual([path, true]);
  }
  expect(pages).toBeGreaterThan(0);
});
