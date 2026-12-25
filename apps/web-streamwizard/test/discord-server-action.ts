import { mock, spyOn } from "bun:test";
import { DiscordChannelType } from "@repo/discord-api";
import { combinePermissions } from "@repo/discord-api/permissions";
import * as sentry from "@repo/sentry";
import * as problems from "@repo/supabase/queries/discord/servers/problems";
import * as serverSettings from "@repo/supabase/queries/discord/servers/settings";
import * as auth from "@/lib/auth";
import { env } from "@/lib/env";
import * as tracking from "@/lib/tracking/track";
import * as access from "@/server/discord/servers/access";
import { discordBot } from "@/server/discord/servers/bot";
import * as lists from "@/server/workflows/discord-lists";
import { fakeDiscord } from "./fake-discord";

export const USER = "user-1";
export const GUILD = "500000000000000021";
export const BOT = "500000000000000001";
/** What is in the server, by kind. */
export const IN_SERVER = {
  text: "500000000000000031",
  voice: "500000000000000033",
  otherVoice: "500000000000000034",
  category: "500000000000000035",
  role: "500000000000000041",
  otherRole: "500000000000000042",
};
export const ELSEWHERE = "500000000000000099";

const channel = (id: string, name: string, type: number) => ({ id, name, type, parent_id: null, position: 0 });
const CHANNELS = [
  channel(IN_SERVER.text, "help", DiscordChannelType.GuildText),
  channel(IN_SERVER.voice, "Join to create", DiscordChannelType.GuildVoice),
  channel(IN_SERVER.otherVoice, "Members", DiscordChannelType.GuildVoice),
  channel(IN_SERVER.category, "Support", DiscordChannelType.GuildCategory),
];
const ROLES = [
  { id: GUILD, name: "@everyone" },
  { id: IN_SERVER.role, name: "Mods" },
  { id: IN_SERVER.otherRole, name: "Helpers" },
];

/** A signed-in streamer with one active server, for tests of its actions. `writes`: what the database and the bot were asked, in order. */
export function streamerWithServer() {
  Object.assign(env, { DISCORD_CLIENT_ID: BOT, DISCORD_BOT_TOKEN: "bot-token" });
  process.env.DISCORD_BOT_TOKEN ??= "bot-token";
  const discord = fakeDiscord();
  const revalidate = mock();
  const signedIn = spyOn(auth, "tryAuthContext");
  const check = spyOn(access, "checkDiscordServer");
  const look = spyOn(lists, "lookAtServer");
  const clear = spyOn(problems, "clearProblems");
  const saveSettings = spyOn(serverSettings, "updateServerSettings");
  const refresh = spyOn(discordBot, "refreshServer");
  const track = spyOn(tracking, "track");
  const report = spyOn(sentry, "reportError");
  const spies = [signedIn, check, look, clear, saveSettings, refresh, track, report];

  const server = { guild_id: GUILD, user_id: USER, name: "Server", removed_at: null };

  return {
    discord,
    look,
    clear,
    saveSettings,
    refresh,
    report,
    revalidate,
    /** Before each test. `settings`: the server's row, as far as it matters. */
    reset(settings: object = {}) {
      for (const spy of spies) spy.mockReset();
      revalidate.mockReset();
      signedIn.mockResolvedValue({ user: { id: USER }, supabase: {}, broadcasterId: "1" } as never);
      check.mockResolvedValue({ status: "active", server, settings: { guild_id: GUILD, ...settings } } as never);
      look.mockResolvedValue({ status: "ready", lists: { readAt: Date.now(), channels: CHANNELS, roles: ROLES, whyNotGive: () => null } } as never);
      clear.mockResolvedValue(undefined);
      saveSettings.mockImplementation(async (_, guildId, patch) => ({ guild_id: guildId, ...settings, ...patch }) as never);
      refresh.mockResolvedValue({ ok: true, data: { ok: true } });
      track.mockResolvedValue(undefined);
      report.mockReturnValue(undefined);
      discord.answer({});
    },
    restore() {
      for (const spy of spies) spy.mockRestore();
      discord.restore();
    },
  };
}

/** Discord's answer about what the bot may do in a channel, under the request it belongs to. */
export const botMay = (channelId: string, ...permissions: bigint[]) => ({
  [`GET /channels/${channelId}/permissions/member/${BOT}`]: () => Response.json({ permissions: combinePermissions(permissions).toString() }),
});

/** The same for the server as a whole. */
export const botMayInServer = (...permissions: bigint[]) => ({
  [`GET /guilds/${GUILD}/permissions/member/${BOT}`]: () => Response.json({ permissions: combinePermissions(permissions).toString() }),
});

export const refused = (error: string) => ({ success: false as const, error });
