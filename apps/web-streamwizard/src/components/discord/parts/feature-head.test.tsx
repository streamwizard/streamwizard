import { afterAll, beforeEach, expect, spyOn, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { DISCORD_FEATURES } from "@/lib/discord/features";
import * as overview from "@/server/discord/servers/overview";
import { FeatureHead } from "./feature-head";

const load = spyOn(overview, "loadServerOverview");
afterAll(() => load.mockRestore());

const access = { server: { guild_id: "500000000000000021" } } as never;
const draw = async (props: { second?: boolean; counted?: boolean } = {}) => renderToStaticMarkup(await FeatureHead({ access, feature: "recap", ...props }));
const UNKNOWN = "Discord didn&#x27;t tell us what the bot may do";

beforeEach(() => void load.mockReset().mockResolvedValue({ features: [], otherProblems: [], permissionsKnown: false }));

test("says once per page that Discord doesn't answer, not at every feature on it", async () => {
  expect(await draw()).toContain(UNKNOWN);
  expect(await draw({ second: true })).not.toContain(UNKNOWN);
});

test("leaves the count to the list when that has one", async () => {
  const recap = { ...DISCORD_FEATURES.find(({ key }) => key === "recap")!, href: null, enabled: true, missing: null, usage: { used: 1, allowed: 2 }, problems: [], missingPermissions: [] };
  load.mockResolvedValue({ features: [recap], otherProblems: [], permissionsKnown: true });
  expect(await draw()).toContain("1 of 2 used");
  expect(await draw({ counted: true })).not.toContain("1 of 2");
});
