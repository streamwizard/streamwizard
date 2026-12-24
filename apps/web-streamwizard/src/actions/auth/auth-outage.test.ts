import { afterAll, expect, mock, spyOn, test } from "bun:test";
import * as sentry from "@repo/sentry";
import { AuthRetryableFetchError, AuthSessionMissingError } from "@supabase/supabase-js";

// The buttons that connect or authorize Twitch and Discord take the visitor to
// another page. When Supabase Auth doesn't answer, that isn't the login page:
// they may well be signed in.

let answer: { data: { user: null }; error: Error };
const realServer = { ...(await import("@repo/supabase/next/server")) };
mock.module("@repo/supabase/next/server", () => ({ ...realServer, createClient: async () => ({ auth: { getUser: async () => answer } }) }));
spyOn(sentry, "reportError").mockReturnValue(undefined);
afterAll(() => {
  mock.restore();
  mock.module("@repo/supabase/next/server", () => realServer);
});

// Under their own specifiers: other test files replace these modules, and bun
// keeps that for the rest of the run.
const [linkFile, authorizeFile] = ["./link-discord?outage", "./authorize-twitch?outage"];
const { linkDiscord, reassignDiscordRole, unlinkDiscord }: typeof import("./link-discord") = await import(linkFile);
const { authorizeTwitchFeature }: typeof import("./authorize-twitch") = await import(authorizeFile);

const destination = (action: () => Promise<unknown>) => action().catch((error: { digest?: string }) => error.digest?.split(";")[2]);

test.each([
  ["linkDiscord", () => linkDiscord()],
  ["reassignDiscordRole", reassignDiscordRole],
  ["unlinkDiscord", unlinkDiscord],
  ["authorizeTwitchFeature", () => authorizeTwitchFeature(["base"])],
])("%s: the error page during an outage, the login page when signed out", async (_, action) => {
  answer = { data: { user: null }, error: new AuthRetryableFetchError("fetch failed", 0) };
  expect(await destination(action)).toBe("/error");
  answer = { data: { user: null }, error: new AuthSessionMissingError() };
  expect(await destination(action)).toBe("/login");
});
