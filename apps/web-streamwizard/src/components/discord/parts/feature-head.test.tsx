import { afterAll, beforeEach, expect, spyOn, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import * as overview from "@/server/discord/servers/overview";
import { FeatureHead } from "./feature-head";

const load = spyOn(overview, "loadServerOverview");
afterAll(() => load.mockRestore());

const access = { server: { guild_id: "500000000000000021" } } as never;
const draw = async (props: { second?: boolean } = {}) => renderToStaticMarkup(await FeatureHead({ access, feature: "recap", ...props }));
const UNKNOWN = "Discord didn&#x27;t tell us what the bot may do";

beforeEach(() => void load.mockReset().mockResolvedValue({ features: [], otherProblems: [], permissionsKnown: false }));

test("says once per page that Discord doesn't answer, not at every feature on it", async () => {
  expect(await draw()).toContain(UNKNOWN);
  expect(await draw({ second: true })).not.toContain(UNKNOWN);
});
