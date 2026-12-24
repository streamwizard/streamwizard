import { afterAll, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import { DiscordMemberNotFoundError } from "@repo/discord-api";
import * as discordApi from "@repo/discord-api";
import * as sentry from "@repo/sentry";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import * as discordQueries from "@repo/supabase/queries/discord/discord";
import * as userQueries from "@repo/supabase/queries/users/user";
import * as tracking from "@/lib/tracking/track";
import * as roles from "@/server/discord/roles";

const DISCORD_ID = "500000000000000061";
const OWNER = { id: DISCORD_ID, email: "streamer@example.com" };
const SETTINGS = "/dashboard/settings/integrations";
const discord = { provider: "discord", identity_data: { provider_id: DISCORD_ID, full_name: "streamer" } };
const twitch = { provider: "twitch", identity_data: { provider_id: "1001", full_name: "streamer" } };

/** What Supabase Auth answers for the code. */
const exchange = mock();
const supabase = { auth: { exchangeCodeForSession: exchange } };
const realServer = { ...(await import("@repo/supabase/next/server")) };
mock.module("@repo/supabase/next/server", () => ({ ...realServer, createClient: async () => supabase }));

const link = spyOn(userQueries, "finishDiscordLink");
const tokenOwner = spyOn(discordApi, "getDiscordTokenOwner");
const guildSettings = spyOn(discordQueries, "getGuildSettings");
const assignRole = spyOn(roles, "assignRole");
const track = spyOn(tracking, "track");
const report = spyOn(sentry, "reportError");
afterAll(() => {
  mock.restore();
  mock.module("@repo/supabase/next/server", () => realServer);
});

const { GET } = await import("./route");

const signedIn = (...identities: unknown[]) => ({
  data: { session: { provider_token: "discord-token", user: { id: "user-1", identities } } },
  error: null,
});

/** Comes back from Discord with this query, and gives where the visitor is sent. */
async function comeBack(query: Record<string, string>): Promise<URL> {
  const url = `https://streamwizard.test/auth/callback/discord?${new URLSearchParams(query)}`;
  const response = await GET(new Request(url));
  return new URL(response.headers.get("location") ?? "");
}
const reasonFor = async (query: Record<string, string>) => {
  const to = await comeBack(query);
  return to.pathname === "/auth/auth-code-error" ? to.searchParams.get("reason") : null;
};

beforeEach(() => {
  exchange.mockReset().mockResolvedValue(signedIn(twitch, discord));
  link.mockReset().mockResolvedValue(undefined);
  tokenOwner.mockReset().mockResolvedValue(OWNER);
  guildSettings.mockReset().mockResolvedValue({ verified_role_id: "role-1" } as never);
  assignRole.mockReset().mockResolvedValue(undefined as never);
  track.mockReset().mockResolvedValue(undefined);
  report.mockReset().mockReturnValue(undefined);
});

describe("Discord callback", () => {
  it("links the Discord account of the session, whatever else the address says", async () => {
    const to = await comeBack({ code: "code", provider_id: "500000000000000069", user_id: "user-2" });
    expect(to.pathname + to.search).toBe(SETTINGS);
    expect(exchange.mock.calls).toEqual([["code"]]);
    expect(tokenOwner.mock.calls).toEqual([["discord-token"]]);
    expect(link.mock.calls).toEqual([[supabaseAdmin, "user-1", OWNER]]);
    expect(assignRole.mock.calls).toEqual([[DISCORD_ID, "role-1"]]);
  });

  it("links the Discord account of this link, not another one on the account", async () => {
    const earlier = { provider: "discord", identity_data: { provider_id: "500000000000000060", full_name: "earlier" } };
    exchange.mockResolvedValue(signedIn(twitch, earlier, discord));
    expect((await comeBack({ code: "code" })).pathname).toBe(SETTINGS);
    expect(link.mock.calls).toEqual([[supabaseAdmin, "user-1", OWNER]]);
    expect(assignRole.mock.calls).toEqual([[DISCORD_ID, "role-1"]]);

    link.mockClear();
    exchange.mockResolvedValue(signedIn(twitch, earlier));
    expect(await reasonFor({ code: "code" })).toBe("missing_identity");
    expect(link).not.toHaveBeenCalled();
  });

  it("links nothing when Discord doesn't say whose link it is", async () => {
    tokenOwner.mockRejectedValue(new Error("401"));
    expect(await reasonFor({ code: "code" })).toBe("link_failed");
    expect(report).toHaveBeenCalledTimes(1);
    exchange.mockResolvedValue({ data: { session: { user: { id: "user-1", identities: [twitch, discord] } } }, error: null });
    expect(await reasonFor({ code: "code" })).toBe("missing_identity");
    expect(link).not.toHaveBeenCalled();
  });

  it("links nothing without a code", async () => {
    expect(await reasonFor({})).toBe("missing_code");
    expect(await reasonFor({ error: "access_denied" })).toBe("access_denied");
    // In the wizard connecting Discord is optional, so a no goes back to it.
    const wizard = await comeBack({ error: "access_denied", next: "/dashboard?onboarding=discord" });
    expect(wizard.pathname + wizard.search).toBe("/dashboard?onboarding=discord");
    expect(exchange).not.toHaveBeenCalled();
    expect(link).not.toHaveBeenCalled();
  });

  it("says when Discord hasn't confirmed the address", async () => {
    const refused = { error: "server_error", error_description: "unverified_address" };
    expect(await reasonFor(refused)).toBe("unverified_address");
    expect(await reasonFor({ ...refused, next: "/dashboard?onboarding=discord" })).toBe("unverified_address");
    // Only as an error, and only these exact words.
    expect(await reasonFor({ error_description: "unverified_address" })).toBe("missing_code");
    expect(await reasonFor({ error: "server_error", error_description: "Error creating identity" })).toBe("provider_error");
    expect(link).not.toHaveBeenCalled();
  });

  it("says when the Discord account is taken, or already on this account", async () => {
    const exists = { error: "server_error", error_code: "identity_already_exists" };
    expect(await reasonFor({ ...exists, error_description: "Identity is already linked to another user" })).toBe("already_linked");
    expect(await reasonFor({ ...exists, error_description: "Identity is already linked" })).toBe("already_connected");
    expect(report).not.toHaveBeenCalled();
  });

  it("reports any other error of Supabase Auth, and doesn't call it a missing code or a no", async () => {
    const refusals: Record<string, string>[] = [
      { error: "server_error", error_code: "unexpected_failure", error_description: "Error creating identity" },
      { error: "invalid_request", error_code: "bad_oauth_state" },
      { error: "access_denied", error_code: "user_banned", error_description: "User is banned" },
    ];
    for (const [index, refusal] of refusals.entries()) {
      expect(await reasonFor({ ...refusal, next: "/dashboard?onboarding=discord" })).toBe("provider_error");
      expect(report).toHaveBeenCalledTimes(index + 1);
    }
    expect(link).not.toHaveBeenCalled();
  });

  it("doesn't blame the visitor's browser when Supabase Auth didn't answer", async () => {
    exchange.mockResolvedValue({ data: { session: null, user: null }, error: { name: "AuthRetryableFetchError", status: 0 } });
    expect(await reasonFor({ code: "code" })).toBe("link_failed");
    expect(report).toHaveBeenCalledTimes(1);
    expect(link).not.toHaveBeenCalled();
  });

  it("links nothing when another browser started the link, the code is refused, or the session has no Discord account", async () => {
    exchange.mockResolvedValue({ ...signedIn(discord), error: { status: 403, code: "user_banned" } });
    expect(await reasonFor({ code: "code" })).toBe("exchange_failed");
    exchange.mockResolvedValue({ data: { session: null, user: null }, error: { status: 400, code: "bad_code_verifier" } });
    expect(await reasonFor({ code: "code" })).toBe("exchange_failed");
    expect(tokenOwner).not.toHaveBeenCalled();
    for (const identities of [[], [twitch], [{ provider: "discord", identity_data: {} }]]) {
      exchange.mockResolvedValue(signedIn(...identities));
      expect(await reasonFor({ code: "code" })).toBe("missing_identity");
    }
    expect(link).not.toHaveBeenCalled();
    expect(assignRole).not.toHaveBeenCalled();
  });

  it("gives no role when the account couldn't be linked", async () => {
    const taken = { code: "23505", message: 'violates "integrations_discord_discord_user_id_key"' };
    link.mockRejectedValue(taken);
    expect(await reasonFor({ code: "code" })).toBe("already_linked");
    expect(report).not.toHaveBeenCalled();

    link.mockRejectedValue(new Error("connection refused"));
    expect(await reasonFor({ code: "code" })).toBe("link_failed");
    expect(report).toHaveBeenCalledTimes(1);
    expect(assignRole).not.toHaveBeenCalled();
    expect(track).not.toHaveBeenCalled();
  });

  it("only sends the visitor on to an address on this site", async () => {
    const { host } = await comeBack({ code: "code" });
    for (const next of ["https://other.example/x?onboarding=1", "//other.example", "/\\other.example", "/\t/other.example"]) {
      const linked = await comeBack({ code: "code", next });
      expect([linked.host, linked.pathname]).toEqual([host, SETTINGS]);
      expect(await reasonFor({ error: "access_denied", next })).toBe("access_denied");
    }
    expect((await comeBack({ code: "code", next: "/dashboard?onboarding=discord" })).pathname).toBe("/dashboard");
  });

  it("stays linked when the role has to wait", async () => {
    assignRole.mockRejectedValue(new DiscordMemberNotFoundError(DISCORD_ID));
    const to = await comeBack({ code: "code" });
    expect(to.pathname + to.search).toBe(`${SETTINGS}?discordRole=pending_membership`);
    expect(track.mock.calls[0]!.slice(0, 2)).toEqual(["discord_linked", { role_status: "pending_membership", source: "settings" }]);
  });
});
