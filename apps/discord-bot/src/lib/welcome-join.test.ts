import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { GuildMember } from "discord.js";

// Not next to the event: the bot loads every file in src/events as one.

// Read when the bot's settings are loaded. Nothing here goes anywhere.
Object.assign(process.env, {
  NODE_ENV: "development",
  SUPABASE_URL: "http://127.0.0.1:54321",
  SUPABASE_SECRET_KEY: "test",
  DISCORD_BOT_TOKEN: "test",
  DISCORD_CLIENT_ID: "test",
  NEXT_PUBLIC_BASE_URL: "http://localhost:3000",
});

const sentry = await import("@repo/sentry");
const analytics = await import("@repo/posthog/server");
const access = await import("@/modules/servers/access");
const lifecycle = await import("./voice/lifecycle");
const discord = await import("@repo/supabase/queries/discord/discord");
const identity = await import("@repo/supabase/queries/users/identity");

const report = spyOn(sentry, "reportError");
const settings = spyOn(discord, "getGuildSettings");
const countJoin = spyOn(discord, "recordGuildMemberJoin");
const linked = spyOn(identity, "getUserIdentity");
spyOn(analytics, "trackServer").mockReturnValue(undefined as never);
spyOn(access, "isOwnServer").mockResolvedValue(true);
spyOn(lifecycle, "admitInvitedMember").mockResolvedValue(undefined as never);
spyOn(console, "log").mockImplementation(() => {});
spyOn(console, "warn").mockImplementation(() => {});
afterAll(() => mock.restore());

const { default: guildMemberAdd } = await import("../events/guildMemberAdd");

const VERIFIED = "900000000000000001";
const addRole = mock(async (_role: string) => {});
const send = mock(async (_message: unknown) => {});

function member(): GuildMember {
  return {
    id: "200000000000000001",
    pending: false,
    user: { bot: false, username: "koala", displayAvatarURL: () => "https://cdn.discordapp.com/a.png" },
    roles: { cache: new Map(), add: addRole },
    guild: { id: "100000000000000001", name: "Wizards", memberCount: 5, systemChannel: { type: 0, name: "general", send } },
  } as unknown as GuildMember;
}

const join = () => guildMemberAdd.execute(member());
const use = (patch: object) => settings.mockResolvedValue({ verified_role_id: VERIFIED, welcome_enabled: true, ...patch } as never);

beforeEach(() => {
  report.mockReset().mockReturnValue(undefined as never);
  countJoin.mockReset().mockResolvedValue(5);
  linked.mockReset().mockResolvedValue({ userId: "u1", twitch: null } as never);
  addRole.mockReset().mockResolvedValue(undefined);
  send.mockReset().mockResolvedValue(undefined);
  use({});
});

describe("the verified role of somebody with a linked account", () => {
  test("comes before the welcome message, which says the roles are there", async () => {
    send.mockImplementation(async () => expect(addRole).toHaveBeenCalledWith(VERIFIED));
    await join();
    expect(send).toHaveBeenCalledTimes(1);
    expect(report).not.toHaveBeenCalled();
  });

  test("is given when welcome messages are off", async () => {
    use({ welcome_enabled: false });
    await join();
    expect(addRole.mock.calls).toEqual([[VERIFIED]]);
    expect(send).not.toHaveBeenCalled();
  });

  test("is given when no welcome channel can be used", async () => {
    const joined = member();
    Object.assign(joined.guild, { systemChannel: null });
    await guildMemberAdd.execute(joined);
    expect(addRole.mock.calls).toEqual([[VERIFIED]]);
  });

  test("is given when the join can't be counted", async () => {
    countJoin.mockRejectedValue(new Error("database down"));
    await join();
    expect(addRole.mock.calls).toEqual([[VERIFIED]]);
    expect(send).toHaveBeenCalledTimes(1);
  });

  test("can't be given: Sentry hears it, and the welcome message still goes out", async () => {
    addRole.mockRejectedValue(new Error("Missing Permissions"));
    await join();
    expect(report.mock.calls.map(([, tag]) => tag)).toEqual(["discord-bot member add: verified role"]);
    expect(send).toHaveBeenCalledTimes(1);
  });
});

test("somebody without a linked account gets no verified role", async () => {
  linked.mockResolvedValue(null);
  await join();
  expect(addRole).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledTimes(1);
});
