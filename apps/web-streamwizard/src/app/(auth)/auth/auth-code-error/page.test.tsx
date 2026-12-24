import { expect, it } from "bun:test";
import { Children, isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ErrorPage from "@/app/error/page";
import AuthCodeErrorPage from "./page";

const textFor = async (reason: string, provider = "twitch") =>
  renderToStaticMarkup(await AuthCodeErrorPage({ searchParams: Promise.resolve({ provider, reason }) }));

it("explains a sign-in with another channel, and one Twitch didn't confirm", async () => {
  expect(await textFor("other_channel")).toContain("different Twitch channel");
  expect(await textFor("channel_check_failed")).toContain("Try again in a minute");
});

it("sends a Discord link that another browser started back to the visitor's own settings", async () => {
  const text = await textFor("exchange_failed", "discord");
  expect(text).toContain("Start again from your own StreamWizard settings.");
  expect(text).toContain("wait ten minutes and try again");
  expect(text).toContain('href="/auth/link/discord"');
});

type Props = { href?: string; prefetch?: boolean; children?: ReactNode };
const elements = (node: ReactNode): Props[] =>
  Children.toArray(node).flatMap((child) => (isValidElement<Props>(child) ? [child.props, ...elements(child.props.children)] : []));

// A prefetch requests the address, and that alone starts a link.
it("starts a new Discord link when the button is pressed, not when the page is shown", async () => {
  const pages = [
    await AuthCodeErrorPage({ searchParams: Promise.resolve({ provider: "discord", reason: "exchange_failed" }) }),
    await ErrorPage({ searchParams: Promise.resolve({ code: "discord_link" }) }),
  ];
  const buttons = pages.flatMap(elements).filter((props) => props.href === "/auth/link/discord");
  expect(buttons.map((props) => props.prefetch)).toEqual([false, false]);
});

it("tells a banned account so, not that it said no", async () => {
  const text = await textFor("account_banned");
  expect(text).toContain("This StreamWizard account is banned");
  expect(text).not.toContain("YOU BLOCKED US");
});

it("says what a refused Discord link needs", async () => {
  expect(await textFor("already_linked", "discord")).toContain("connected to a different StreamWizard account");
  // Also what a second tab gets while the first one's try isn't finished.
  expect(await textFor("already_connected", "discord")).toContain("If they don&#x27;t, an earlier try got in the way, so try again.");
  expect(await textFor("provider_error", "discord")).toContain("so we saved nothing. Try again in a minute.");
});

it("says what to do about a sign-in method the account can't have", async () => {
  expect(await textFor("second_twitch_account")).toContain("an account has one channel");
  expect(await textFor("unverified_address", "discord")).toContain("Confirm your email address at Discord first, then try again.");
  for (const reason of ["other_sign_in_method", "no_channel"]) {
    expect(await textFor(reason)).toContain("Open a ticket in our Discord and we&#x27;ll sort it out.");
  }
});
