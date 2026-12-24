import { ChannelType, PermissionFlagsBits, type CategoryChannel, type Guild, type VoiceBasedChannel } from "discord.js";
import type { VoiceHub } from "@repo/supabase/queries/discord/voice";
import type { RawOverwrite } from "@/lib/voice/overwrites";
import { holdable } from "./held-permissions";
import type { VoiceProblem } from "./problems";

// What keeps a lobby in a streamer's server from working, read from what the
// bot already knows about the server. So a join that can't work costs no
// request, and the dashboard can say why before anybody joins.

/** Discord's own limits. */
const CATEGORY_CHANNELS_MAX = 50;
const SERVER_CHANNELS_MAX = 500;

type NamedPermission = readonly [bigint, string];

/** Without one of these no channel can be made, or nobody can be moved into it. By the names Discord shows. */
const NEEDED: readonly NamedPermission[] = [
  [PermissionFlagsBits.ViewChannel, "View Channels"],
  [PermissionFlagsBits.ManageChannels, "Manage Channels"],
  [PermissionFlagsBits.Connect, "Connect"],
  [PermissionFlagsBits.MoveMembers, "Move Members"],
];

/** For locking, hiding, banning and inviting, and for the message with the buttons. */
const EXTRAS: readonly NamedPermission[] = [
  [PermissionFlagsBits.ManageRoles, "Manage Roles"],
  [PermissionFlagsBits.SendMessages, "Send Messages"],
  [PermissionFlagsBits.EmbedLinks, "Embed Links"],
  [PermissionFlagsBits.ReadMessageHistory, "Read Message History"],
  [PermissionFlagsBits.PinMessages, "Pin Messages"],
  [PermissionFlagsBits.CreateInstantInvite, "Create Invite"],
];

/** A category can have rules for everything there is, and the database keeps 500 characters. */
const NAMES_MAX = 8;

function listed(names: readonly string[]): string {
  const more = names.length - NAMES_MAX;
  return new Intl.ListFormat("en").format(more > 0 ? [...names.slice(0, NAMES_MAX), `${more} more`] : names);
}

/** The hub's category when it still exists, otherwise the lobby's own. */
export function parentFor(guild: Guild, hub: Pick<VoiceHub, "category_id">, lobby: VoiceBasedChannel): CategoryChannel | null {
  const configured = hub.category_id ? guild.channels.cache.get(hub.category_id) : undefined;
  if (configured?.type === ChannelType.GuildCategory) return configured;
  return lobby.parent;
}

export function findLobby(guild: Guild, hub: Pick<VoiceHub, "lobby_channel_id">): VoiceBasedChannel | null {
  const lobby = guild.channels.cache.get(hub.lobby_channel_id);
  return lobby?.isVoiceBased() ? lobby : null;
}

/** Threads don't count towards the limit. */
const channelCount = (guild: Guild): number => guild.channels.cache.filter((channel) => !channel.isThread()).size;

function permissionProblems(guild: Guild, lobby: VoiceBasedChannel, parent: CategoryChannel | null): VoiceProblem[] {
  const me = guild.members.me;
  // Can't tell: then Discord's own answer decides.
  if (!me) return [];
  const problems: VoiceProblem[] = [];

  const missing = NEEDED.filter(([bit]) => !me.permissions.has(bit)).map(([, name]) => name);
  if (missing.length > 0) {
    problems.push({ code: "missing_permission", detail: `The bot's role needs ${listed(missing)} to make voice channels.` });
  } else {
    const inCategory = parent?.permissionsFor(me);
    const missingThere = inCategory ? NEEDED.filter(([bit]) => !inCategory.has(bit)).map(([, name]) => name) : [];
    if (missingThere.length > 0) {
      problems.push({ code: "missing_permission", detail: `The category's own settings keep these from the bot: ${listed(missingThere)}. Allow them there.` });
    } else if (!lobby.permissionsFor(me).has(PermissionFlagsBits.ViewChannel)) {
      problems.push({ code: "missing_permission", detail: "The bot can't see the lobby. Give it View Channel there." });
    }
  }

  const extras = EXTRAS.filter(([bit]) => !me.permissions.has(bit)).map(([, name]) => name);
  if (extras.length > 0) {
    problems.push({
      code: "missing_extras",
      detail: `Without ${listed(extras)} the bot can't do everything in the channels it makes, such as locking them or posting the buttons.`,
    });
  }
  return problems;
}

const rawOverwritesOf = (parent: CategoryChannel): RawOverwrite[] =>
  parent.permissionOverwrites.cache.map(({ id, type, allow, deny }) => ({ id, type, allow: allow.bitfield, deny: deny.bitfield }));

/** Everything that is wrong with a lobby right now. Empty: it works, as far as the bot can see. */
export function checkHub(guild: Guild, hub: VoiceHub): VoiceProblem[] {
  const lobby = findLobby(guild, hub);
  if (!lobby) return [{ code: "lobby_missing", detail: "The lobby was deleted in Discord. Pick another voice channel." }];

  const parent = parentFor(guild, hub, lobby);
  const problems = permissionProblems(guild, lobby, parent);

  if (hub.category_id && parent?.id !== hub.category_id) {
    problems.push({ code: "category_missing", detail: "The category was deleted in Discord, so new channels go where the lobby is. Pick another one." });
  }
  if (parent && parent.children.cache.size >= CATEGORY_CHANNELS_MAX) {
    problems.push({ code: "category_full", detail: `Discord allows ${CATEGORY_CHANNELS_MAX} channels in a category, and this one is full. Remove some, or pick another one.` });
  }
  if (channelCount(guild) >= SERVER_CHANNELS_MAX) {
    problems.push({ code: "server_full", detail: `Discord allows ${SERVER_CHANNELS_MAX} channels in a server, and yours is full. Remove some first.` });
  }

  const unheld = parent ? holdable(rawOverwritesOf(parent), guild).leftOut : [];
  if (unheld.length > 0) {
    problems.push({
      code: "category_permissions",
      detail: `The category has rules for ${listed(unheld)}. The bot can't copy those to new channels, because it doesn't have these permissions itself.`,
    });
  }
  return problems;
}
