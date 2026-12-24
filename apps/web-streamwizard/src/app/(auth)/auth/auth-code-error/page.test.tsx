import { expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import AuthCodeErrorPage from "./page";

const textFor = async (reason: string, provider = "twitch") =>
  renderToStaticMarkup(await AuthCodeErrorPage({ searchParams: Promise.resolve({ provider, reason }) }));

it("explains a sign-in with another channel, and one Twitch didn't confirm", async () => {
  expect(await textFor("other_channel")).toContain("different Twitch channel");
  expect(await textFor("channel_check_failed")).toContain("Try again in a minute");
});

it("says what to do about a sign-in method the account can't have", async () => {
  expect(await textFor("second_twitch_account")).toContain("an account has one channel");
  expect(await textFor("unverified_address", "discord")).toContain("Confirm your email address at Discord first, then try again.");
  for (const reason of ["other_sign_in_method", "no_channel"]) {
    expect(await textFor(reason)).toContain("Open a ticket in our Discord and we&#x27;ll sort it out.");
  }
});
