import { afterAll, afterEach, expect, mock, spyOn, test } from "bun:test";
import type { User } from "@supabase/supabase-js";
import { installDom, later } from "../../../test/dom";

let address = "";
const navigation = await import("next/navigation");
mock.module("next/navigation", () => ({
  ...navigation,
  useRouter: () => ({ push: () => {} }),
  useSearchParams: () => new URLSearchParams(address),
}));

const dom = await installDom();
const lookUp = spyOn(await import("@/actions/twitch/search"), "LookupTwitchGame");
const { SessionContext } = await import("@/providers/session-provider");
const { default: TwitchClipSearchForm } = await import("./twitch-clip-filter-form");

type Game = Awaited<ReturnType<typeof lookUp>>;
const game = (id: string, name: string): Game => ({ id, name, box_art_url: "", igdb_id: "" });
const open = (query: string) => {
  address = query;
  return dom.show(
    <SessionContext.Provider value={{ user_metadata: {} } as User}>
      <TwitchClipSearchForm key="form" />
    </SessionContext.Provider>,
  );
};
const chip = () => document.querySelector('[aria-label^="Remove"]')?.getAttribute("aria-label") ?? null;

afterEach(() => dom.unmount());
afterAll(async () => {
  mock.restore();
  await dom.restore();
});

test("the category chip never names a category other than the one in the address", async () => {
  const answers = { "1": later<Game>(), "2": later<Game>() };
  lookUp.mockImplementation((id) => answers[id as "1" | "2"].promise);

  await open("game_id=1");
  expect(chip()).toBe("Remove Category filter");
  await open("game_id=2");
  await answers["2"].answer(game("2", "Chess"));
  expect(chip()).toBe("Remove Category: Chess filter");
  // The first lookup answers last.
  await answers["1"].answer(game("1", "Rocket League"));
  expect(chip()).toBe("Remove Category: Chess filter");

  await open("");
  expect(chip()).toBeNull();
});
