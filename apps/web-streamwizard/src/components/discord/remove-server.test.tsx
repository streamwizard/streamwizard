import { afterAll, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

const realNavigation = { ...(await import("next/navigation")) };
mock.module("next/navigation", () => ({ ...realNavigation, useRouter: () => ({}) }));
afterAll(() => void mock.module("next/navigation", () => realNavigation));

const { RemoveServer, whatDeletingDoes } = await import("./remove-server");

test("a server the bot already left only offers to delete what is saved, and doesn't say the bot leaves", () => {
  const draw = (botIsIn: boolean) => renderToStaticMarkup(<RemoveServer guildId="500000000000000021" name="Server" botIsIn={botIsIn} />);
  for (const botIsIn of [true, false]) expect(draw(botIsIn)).toContain("Danger zone");
  expect(draw(true)).toContain("Remove the bot");
  expect(draw(false)).not.toMatch(/Remove the bot|leaves your server/);
  expect(draw(false)).toContain("Everything we saved about this server goes");
});

test("the question before deleting says everything that goes, and that the bot leaves when it is still in", () => {
  expect(whatDeletingDoes(true)).toContain("The bot takes back the roles it gave and leaves your server. Everything we saved about this server goes");
  expect(whatDeletingDoes(false)).toStartWith("Everything we saved about this server goes");
  for (const botIsIn of [true, false]) expect(whatDeletingDoes(botIsIn)).toContain("so does the connection each viewer made");
});
