import type { Guild, GuildMember } from "discord.js";
import { SERVER_ROUTES } from "@repo/discord-bot-client/contract";
import { serverRoute } from "@/http/server-route";

/** The page that asks gives up after five seconds. */
const TIMEOUT_MS = 4_000;

/** The members with these ids who are in the server. Discord gives all of them in one answer. */
async function membersOf(guild: Guild, userIds: string[]): Promise<GuildMember[]> {
  const { cache } = guild.members;
  const missing = userIds.filter((id) => !cache.has(id));
  const asked = missing.length > 0 ? [...(await guild.members.fetch({ user: missing, time: TIMEOUT_MS })).values()] : [];
  return [...userIds.flatMap((id) => cache.get(id) ?? []), ...asked.filter(({ id }) => !cache.has(id))];
}

/** Names for the list of the most active members. We don't save them, so the page asks for them each time. */
export const memberNamesRoute = serverRoute(SERVER_ROUTES.memberNames, async ({ guild, body: { userIds } }) => ({
  members: (await membersOf(guild, userIds)).map((member) => ({
    id: member.id,
    name: member.displayName,
    avatarUrl: member.displayAvatarURL({ size: 64, extension: "webp" }),
  })),
}));
