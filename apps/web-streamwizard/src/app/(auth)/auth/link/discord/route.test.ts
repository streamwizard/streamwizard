import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import * as sentry from "@repo/sentry";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import * as userQueries from "@repo/supabase/queries/users/user";

// Discord's bot and the error pages send people here to connect their account.

const CONSENT = "https://auth.example/consent";

const getUser = mock();
const linkIdentity = mock();
const realServer = { ...(await import("@repo/supabase/next/server")) };
mock.module("@repo/supabase/next/server", () => ({ ...realServer, createClient: async () => ({ auth: { getUser, linkIdentity } }) }));
const startLink = spyOn(userQueries, "startDiscordLink");
const report = spyOn(sentry, "reportError");
afterAll(() => {
  mock.restore();
  mock.module("@repo/supabase/next/server", () => realServer);
});

const { GET } = await import("./route");

const destination = async () => {
  const to = new URL((await GET(new Request("https://streamwizard.test/auth/link/discord"))).headers.get("location") ?? "");
  return to.href === CONSENT ? CONSENT : to.pathname + to.search;
};

beforeEach(() => {
  getUser.mockReset().mockResolvedValue({ data: { user: { id: "user-1" } }, error: null });
  linkIdentity.mockReset().mockResolvedValue({ data: { url: CONSENT }, error: null });
  startLink.mockReset().mockResolvedValue(undefined);
  report.mockReset().mockReturnValue(undefined);
});

describe("/auth/link/discord", () => {
  test("goes to Discord's consent page, after taking off what an earlier try left", async () => {
    startLink.mockImplementation(async () => expect(linkIdentity).not.toHaveBeenCalled());
    expect(await destination()).toBe(CONSENT);
    expect(startLink.mock.calls).toEqual([[supabaseAdmin, "user-1"]]);
    expect(new URL(linkIdentity.mock.calls[0]![0].options.redirectTo).pathname).toBe("/auth/callback/discord");
  });

  test("a link that can't start goes to the error page and is reported", async () => {
    startLink.mockRejectedValueOnce(new Error("no answer"));
    expect(await destination()).toBe("/error?code=discord_link");
    linkIdentity.mockResolvedValue({ data: { url: null }, error: new Error("manual linking is off") });
    expect(await destination()).toBe("/error?code=discord_link");
    expect(report).toHaveBeenCalledTimes(2);
  });

  test("says it isn't working when Supabase Auth doesn't answer, instead of asking for a login", async () => {
    getUser.mockResolvedValue({ data: { user: null }, error: { name: "AuthRetryableFetchError", status: 0 } });
    expect(await destination()).toBe("/error?code=discord_link");
    expect(report).toHaveBeenCalledTimes(1);
    expect(startLink).not.toHaveBeenCalled();
  });

  test("a signed-out visitor logs in first and comes back", async () => {
    getUser.mockResolvedValue({ data: { user: null }, error: { name: "AuthSessionMissingError", status: 400 } });
    expect(await destination()).toBe("/login?next=%2Fauth%2Flink%2Fdiscord");
    expect(startLink).not.toHaveBeenCalled();
  });
});
