import "server-only";

import { DiscordApi } from "@repo/discord-api";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { reportError } from "@repo/sentry";
import { listActiveServers } from "@repo/supabase/queries/discord/servers/servers";
import { channelKind } from "@repo/ui/components/discord/channel-kind";
import type { FieldInput, TriggerDef } from "@repo/workflows/catalog/types";
import type { NeutralEvent } from "@repo/workflows/events/types";
import { type StreamerInDiscord, tryItEvent } from "@repo/workflows/messages";
import { ActionError } from "@/lib/action-error";
import { POST_CHANNELS } from "@/lib/discord/picker-options";
import { lookAtServer, type ServerLists } from "./discord-lists";

const SILENT = "Discord didn't answer, so this can't be tried right now. Nothing was saved or run. Try again in a minute.";

interface TestSettings {
  config: Record<string, unknown>;
  /** The channel the streamer picked for the test. "" when no step needs one. */
  channelId: string;
  /** The workflow uses the member's roles, so the test needs the real ones. */
  needsRoles?: boolean;
}

interface TestPlace extends StreamerInDiscord {
  /** The name of the role the trigger is about. */
  roleName: string | null;
  /** And of the voice channel. */
  voiceName: string | null;
}

/** What a test has to find in the server it happens in. "" for what the workflow doesn't need. */
interface Needed {
  roleId: string;
  voiceId: string;
  channelId: string;
}
type Found = Pick<TestPlace, "channel" | "roleName" | "voiceName">;

function findIn(lists: ServerLists, { roleId, voiceId, channelId }: Needed): Found | null {
  const role = lists.roles.find(({ id }) => id === roleId);
  const voice = lists.channels.find(({ id, type }) => id === voiceId && channelKind(type) === "voice");
  const channel = lists.channels.find(({ id }) => id === channelId);
  const kind = channel && channelKind(channel.type);
  if ((roleId && !role) || (voiceId && !voice) || (channelId && !(kind && POST_CHANNELS.includes(kind)))) return null;
  return { channel: channel ? { id: channel.id, name: channel.name } : null, roleName: role?.name ?? null, voiceName: voice?.name ?? null };
}

/**
 * The roles the streamer has themselves, so a check on one goes the way it would
 * for them. A test of a role somebody gets or loses starts right after that.
 */
async function rolesInTest(member: TestPlace["member"], serverId: string, lists: ServerLists, type: string, roleId: string): Promise<TestPlace["member"]> {
  const held = await new DiscordApi({ guildId: serverId }).members.getRoleIds(member.id).catch((error: unknown) => {
    reportError(error, "workflows.test_roles", { serverId });
    throw new ActionError(SILENT);
  });
  const ids = new Set(held ?? []);
  if (type === "discord.role_gained") ids.add(roleId);
  if (type === "discord.role_lost") ids.delete(roleId);
  return { ...member, roles: lists.roles.filter(({ id }) => ids.has(id)).map(({ id, name }) => ({ id, name })) };
}

/**
 * Where a test happens: one of the streamer's own servers, with the Discord
 * account that added the bot there as the member. That account is theirs and is
 * always in the server, so a role a test gives goes to them and nobody else.
 */
async function testPlace(userId: string, name: string, trigger: TriggerDef, { config, channelId, needsRoles = false }: TestSettings): Promise<TestPlace> {
  const setting = (input: FieldInput): string => {
    const field = trigger.fields.find((candidate) => candidate.input === input);
    const value = field && config[field.key];
    return typeof value === "string" ? value : "";
  };
  const [serverId, roleId, voiceId] = [setting("discord_server"), setting("discord_role"), setting("discord_voice")];
  const servers = (await listActiveServers(supabaseAdmin, { userId })).flatMap(({ server }) =>
    server.added_by_discord_user_id ? [{ id: server.guild_id, name: server.name, memberId: server.added_by_discord_user_id }] : [],
  );
  if (servers.length === 0) throw new ActionError("This workflow starts in your Discord server, and the bot isn't in one yet. Add it on the Discord page first.");

  const allowed = servers.filter(({ id }) => serverId === "" || id === serverId);
  const place = (server: (typeof servers)[number], found: Found): TestPlace => ({
    server: { id: server.id, name: server.name },
    member: { id: server.memberId, name },
    ...found,
  });
  const first = allowed[0];
  if (!first) throw new ActionError("The server this workflow starts in isn't on your account any more. Pick another one first.");
  if (!roleId && !voiceId && !channelId && !needsRoles) return place(first, { channel: null, roleName: null, voiceName: null });

  const looks = await Promise.all(allowed.map(async (server) => ({ server, look: await lookAtServer(userId, server.id) })));
  for (const { server, look } of looks) {
    const found = look.status === "ready" ? findIn(look.lists, { roleId, voiceId, channelId }) : null;
    if (!found || look.status !== "ready") continue;
    const there = place(server, found);
    return needsRoles ? { ...there, member: await rolesInTest(there.member, server.id, look.lists, trigger.type, roleId) } : there;
  }
  if (looks.some(({ look }) => look.status === "not_answering")) throw new ActionError(SILENT);
  const stopped = looks.find(({ look }) => look.status === "stopped")?.look;
  if (!channelId && !roleId && !voiceId && stopped?.status === "stopped") throw new ActionError(stopped.text);
  if (channelId) throw new ActionError("The bot can't find that channel where this workflow starts. Pick another one for the test.");
  throw new ActionError(
    voiceId ? "The bot can't find the voice channel this workflow starts with. Pick another one first." : "The bot can't find the role this workflow starts with. Pick another one first.",
  );
}

/** The event of a test of a workflow that starts in Discord: its trigger's sample, done by the streamer in their own server. */
export async function discordTestEvent(
  userId: string,
  streamer: { id: string; login: string; name: string },
  trigger: TriggerDef,
  settings: TestSettings,
): Promise<NeutralEvent> {
  const { roleName, voiceName, ...discord } = await testPlace(userId, streamer.name, trigger, settings);
  const event = tryItEvent(trigger.sample, settings.config, { ...streamer, discord });
  switch (event.type) {
    case "discord.role_gained":
      return { ...event, data: { ...event.data, role: { ...event.data.role, name: roleName ?? event.data.role.name } } };
    case "discord.role_lost":
      return { ...event, data: { ...event.data, role: { ...event.data.role, name: roleName ?? event.data.role.name } } };
    case "discord.voice_joined":
      return { ...event, data: { ...event.data, voice: { ...event.data.voice, name: voiceName ?? event.data.voice.name } } };
    case "discord.voice_left":
      return { ...event, data: { ...event.data, voice: { ...event.data.voice, name: voiceName ?? event.data.voice.name } } };
    default:
      return event;
  }
}
