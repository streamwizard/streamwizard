import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { DiscordMemberNotFoundError } from "@repo/discord-api";
import * as sentry from "@repo/sentry";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import * as discordQueries from "@repo/supabase/queries/discord/discord";
import * as userQueries from "@repo/supabase/queries/users/user";
import { redirect } from "next/navigation";
import * as auth from "@/lib/auth";
import * as tracking from "@/lib/tracking/track";
import * as roles from "@/server/discord/roles";

// Connecting a Discord account and asking for the server role again.
// Disconnecting is tested in sign-in-methods.test.ts.

const ME = "11111111-0000-4000-8000-000000000051";
const DISCORD_ID = "500000000000000051";
const CONSENT = "https://auth.example/consent";
const SETTINGS = "/dashboard/settings/integrations";

const linkIdentity = mock();
const supabase = { auth: { linkIdentity } };

const realHeaders = { ...(await import("next/headers")) };
mock.module("next/headers", () => ({ ...realHeaders, headers: async () => new Headers({ origin: "https://streamwizard.test" }) }));
const realCache = { ...(await import("next/cache")) };
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {} }));

const signedIn = spyOn(auth, "getAuthContextOrRedirect");
const startLink = spyOn(userQueries, "startDiscordLink");
const integration = spyOn(userQueries, "getDiscordIntegrationByUserId");
const guildSettings = spyOn(discordQueries, "getGuildSettings");
const assignRole = spyOn(roles, "assignRole");
const report = spyOn(sentry, "reportError");
spyOn(tracking, "track").mockResolvedValue(undefined);
afterAll(() => {
  mock.restore();
  mock.module("next/headers", () => realHeaders);
  mock.module("next/cache", () => realCache);
});

const { linkDiscord, reassignDiscordRole } = await import("./link-discord");

/** Where the action sends the visitor, or null when they stay on the page. */
async function destination(action: Promise<void>): Promise<string | null> {
  try {
    await action;
    return null;
  } catch (error) {
    const { digest } = error as { digest?: string };
    if (!digest?.startsWith("NEXT_REDIRECT;")) throw error;
    return digest.split(";")[2] ?? null;
  }
}

beforeEach(() => {
  linkIdentity.mockReset().mockResolvedValue({ data: { url: CONSENT }, error: null });
  signedIn.mockReset().mockResolvedValue({ supabase, user: { id: ME }, broadcasterId: "1001" } as never);
  startLink.mockReset().mockResolvedValue(undefined);
  integration.mockReset().mockResolvedValue({ data: { discord_user_id: DISCORD_ID }, error: null } as never);
  guildSettings.mockReset().mockResolvedValue({ verified_role_id: "role-1" } as never);
  assignRole.mockReset().mockResolvedValue(undefined as never);
  report.mockReset().mockReturnValue(undefined);
});

describe("linkDiscord", () => {
  const returnAddress = () => new URL(linkIdentity.mock.calls.at(-1)![0].options.redirectTo);

  test("goes to Discord's consent page, and back to where the user was", async () => {
    expect(await destination(linkDiscord("/dashboard?onboarding=discord"))).toBe(CONSENT);
    expect(linkIdentity.mock.calls[0]![0]).toMatchObject({ provider: "discord", options: { scopes: "identify" } });
    expect(returnAddress().origin + returnAddress().pathname).toBe("https://streamwizard.test/auth/callback/discord");
    expect(returnAddress().searchParams.get("next")).toBe("/dashboard?onboarding=discord");
  });

  test("first takes off what an earlier try left on the caller's account", async () => {
    startLink.mockImplementation(async () => expect(linkIdentity).not.toHaveBeenCalled());
    expect(await destination(linkDiscord())).toBe(CONSENT);
    expect(startLink.mock.calls).toEqual([[supabaseAdmin, ME]]);
  });

  test("leaves out a return address that isn't on this site", async () => {
    for (const next of [undefined, "https://other.example", "//other.example", "/\\other.example", { next: "/dashboard" }]) {
      expect(await destination(linkDiscord(next as string))).toBe(CONSENT);
      expect(returnAddress().search).toBe("");
    }
  });

  test("asks nothing of Discord for a signed-out caller", async () => {
    signedIn.mockImplementation(async () => redirect("/login"));
    expect(await destination(linkDiscord())).toBe("/login");
    expect(startLink).not.toHaveBeenCalled();
    expect(linkIdentity).not.toHaveBeenCalled();
  });

  test("a link that can't start goes to the error page and is reported", async () => {
    const error = new Error("manual linking is off");
    linkIdentity.mockResolvedValue({ data: { url: null }, error });
    expect(await destination(linkDiscord())).toBe("/error?code=discord_link");
    startLink.mockRejectedValue(error);
    expect(await destination(linkDiscord())).toBe("/error?code=discord_link");
    expect(report.mock.calls.map((args) => args[0])).toEqual([error, error]);
  });
});

describe("reassignDiscordRole", () => {
  test("gives the role to the Discord account linked to the caller", async () => {
    expect(await destination(reassignDiscordRole())).toBeNull();
    expect(integration.mock.calls).toEqual([[supabase as never, ME]]);
    expect(assignRole.mock.calls).toEqual([[DISCORD_ID, "role-1"]]);
  });

  test("gives no role to a signed-out caller, or without a linked account", async () => {
    signedIn.mockImplementationOnce(async () => redirect("/login"));
    expect(await destination(reassignDiscordRole())).toBe("/login");

    integration.mockResolvedValue({ data: null, error: { code: "PGRST116" } } as never);
    expect(await destination(reassignDiscordRole())).toBe("/error");
    expect(assignRole).not.toHaveBeenCalled();
  });

  test("does nothing when the server has no such role", async () => {
    guildSettings.mockResolvedValue({ verified_role_id: null } as never);
    expect(await destination(reassignDiscordRole())).toBeNull();
    expect(assignRole).not.toHaveBeenCalled();
  });

  test("says why the role didn't come", async () => {
    assignRole.mockRejectedValueOnce(new DiscordMemberNotFoundError(DISCORD_ID));
    expect(await destination(reassignDiscordRole())).toBe(`${SETTINGS}?discordRole=pending_membership`);
    expect(report).not.toHaveBeenCalled();

    assignRole.mockRejectedValueOnce(new Error("Discord is down"));
    expect(await destination(reassignDiscordRole())).toBe(`${SETTINGS}?discordRole=failed`);
    expect(report).toHaveBeenCalledTimes(1);
  });
});
