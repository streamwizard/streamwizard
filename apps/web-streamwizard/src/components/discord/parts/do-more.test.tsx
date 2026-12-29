import { afterAll, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

// Spread the real exports: bun shares module mocks across test files.
const realNavigation = await import("next/navigation");
mock.module("next/navigation", () => ({ ...realNavigation, useRouter: () => ({ push: () => {} }) }));
afterAll(() => mock.restore());

const { DoMore } = await import("./do-more");
const { templateDiscord } = await import("@/components/shared/workflows/template-lists");

const block = (page: "welcome" | "messages") => renderToStaticMarkup(<DoMore guildId="300000000000000001" page={page} />);

test("each page has the few workflows that fit it, and all of them can be used", () => {
  const welcome = block("welcome");
  expect(welcome).toContain("Help new members pick a role");
  expect(welcome.match(/<button/g)).toHaveLength(3);
  const messages = block("messages");
  expect(messages).toContain("Sound button in Discord");
  expect(messages.match(/<button/g)).toHaveLength(2);
  expect(welcome + messages).not.toContain("disabled=\"\"");
});

test("a workflow made from a server's page is for that server, also without a channel", () => {
  expect(templateDiscord({}, "1")).toEqual({ serverId: "1" });
  expect(templateDiscord({ channelId: "11" }, "1")).toEqual({ serverId: "1", channelId: "11" });
  expect(templateDiscord({ channelId: "11" })).toEqual({ channelId: "11" });
});
