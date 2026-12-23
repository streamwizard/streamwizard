import { expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import AuthCodeErrorPage from "./page";

const textFor = async (reason: string) =>
  renderToStaticMarkup(await AuthCodeErrorPage({ searchParams: Promise.resolve({ provider: "twitch", reason }) }));

it("explains a sign-in with another channel, and one Twitch didn't confirm", async () => {
  expect(await textFor("other_channel")).toContain("different Twitch channel");
  expect(await textFor("channel_check_failed")).toContain("Try again in a minute");
});
