import { expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

mock.module("@/actions/auth/authorize-twitch", () => ({ authorizeTwitchFeature: async () => {} }));

const { TwitchReconnectBanner } = await import("./twitch-reconnect-banner");

test("asks to connect Twitch again while the login is refused", () => {
  const html = renderToStaticMarkup(<TwitchReconnectBanner initialRefused />);
  expect(html).toContain("Connect Twitch again");
  expect(html).toMatch(/<button[^>]*>.*Connect Twitch<\/button>/);
});

test("shows nothing while it works", () => {
  expect(renderToStaticMarkup(<TwitchReconnectBanner initialRefused={false} />)).toBe("");
});
