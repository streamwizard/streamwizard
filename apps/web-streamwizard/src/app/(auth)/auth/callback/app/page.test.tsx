import { expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import AppSignInPage from "./page";

const htmlFor = async (searchParams: Record<string, string>) =>
  renderToStaticMarkup(await AppSignInPage({ searchParams: Promise.resolve(searchParams) }));

it("gives a button that opens the app with the code", async () => {
  const html = await htmlFor({ code: "abc-123" });
  expect(html).toContain('href="intent://login-callback?code=abc-123#Intent;');
  expect(html).toContain("Open StreamWizard Live");
});

it("says so when Twitch refused, and still leads back to the app", async () => {
  const html = await htmlFor({ error: "access_denied" });
  expect(html).toContain("Twitch sign-in didn&#x27;t finish");
  expect(html).toContain("intent://login-callback?error=access_denied");
});

it("keeps the button with the code out of analytics", async () => {
  expect(await htmlFor({ code: "abc-123" })).toMatch(/<a [^>]*class="[^"]*\bph-no-capture\b/);
});

it("has no button when nobody is signing in", async () => {
  expect(await htmlFor({})).not.toContain("<a ");
});
