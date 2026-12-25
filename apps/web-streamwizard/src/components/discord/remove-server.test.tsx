import { afterAll, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

const realNavigation = { ...(await import("next/navigation")) };
mock.module("next/navigation", () => ({ ...realNavigation, useRouter: () => ({}) }));
afterAll(() => void mock.module("next/navigation", () => realNavigation));

const { RemoveServer } = await import("./remove-server");

test("a server the bot already left only offers to delete what is saved, and doesn't say the bot leaves", () => {
  const draw = (botIsIn: boolean) => renderToStaticMarkup(<RemoveServer guildId="500000000000000021" name="Server" botIsIn={botIsIn} />);
  expect(draw(true)).toContain("Remove the bot");
  expect(draw(true)).toContain("The bot takes back the roles it gave and leaves your server. Everything we saved about this server goes");
  expect(draw(false)).not.toMatch(/Remove the bot|leaves your server/);
  expect(draw(false)).toContain("Everything we saved about this server goes");
  for (const text of [draw(true), draw(false)]) expect(text).toContain("so does the connection each viewer made");
});
