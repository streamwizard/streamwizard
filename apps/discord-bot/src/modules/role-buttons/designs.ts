import { parseBuiltMessage, parseTicketPanel, pickableRoles, type PickableRole } from "@repo/discord-message";
import { supabase } from "@repo/supabase";
import { listBuiltMessages } from "@repo/supabase/queries/discord/built-messages";
import { listTicketPanels } from "@repo/supabase/queries/discord/servers/ticket-panels";
import { getServerSettings } from "@repo/supabase/queries/discord/servers/settings";
import { TtlCache } from "@repo/ttl-cache";

// The roles people can pick in the messages somebody designed for a server,
// with a button or from a dropdown. One counts only while one of these designs
// still has it in that place: an old copy of a message stays in a channel after
// its design has changed.

interface ServerButtons {
  readAt: number;
  /** In any design, posted or still a draft, by keyOf(). */
  known: ReadonlyMap<string, PickableRole>;
  /** All those roles. */
  roleIds: ReadonlySet<string>;
  /** The ones that are in Discord now. */
  postedRoleIds: ReadonlySet<string>;
}

/** How long a role that was found stays found. */
const FOUND_MS = 60_000;
/** One that isn't found may have been posted a moment ago, so then the designs are read again, but not for every press. */
const NOT_FOUND_MS = 5_000;

const servers = new TtlCache<ServerButtons>({ ttlMs: FOUND_MS });

const keyOf = ({ partId, roleId }: Pick<PickableRole, "partId" | "roleId">): string => `${partId}:${roleId}`;

async function readButtons(guildId: string): Promise<ServerButtons> {
  const readAt = Date.now();
  const [messages, panels, settings] = await Promise.all([
    listBuiltMessages(supabase, guildId),
    listTicketPanels(supabase, guildId),
    getServerSettings(supabase, guildId),
  ]);
  const posted = [
    ...messages.map((row) => parseBuiltMessage(row.published)),
    ...panels.filter((row) => row.channel_id).map((row) => parseTicketPanel(row.panel).message),
    settings?.welcome_enabled ? parseBuiltMessage(settings.welcome_message) : null,
  ].flatMap(pickableRoles);
  // A timed message can go out without being published, and the messages of a
  // welcome that was switched off are still in the channel.
  const others = [
    ...messages.map((row) => parseBuiltMessage(row.draft)),
    parseBuiltMessage(settings?.welcome_message),
  ].flatMap(pickableRoles);
  // What is in Discord goes last, so a draft of the same message doesn't count over it.
  const all = [...others, ...posted];
  return {
    readAt,
    known: new Map(all.map((role) => [keyOf(role), role])),
    roleIds: new Set(all.map(({ roleId }) => roleId)),
    postedRoleIds: new Set(posted.map(({ roleId }) => roleId)),
  };
}

export async function readServerButtons(guildId: string): Promise<ServerButtons> {
  const buttons = await servers.fetch(guildId, () => readButtons(guildId));
  if (!buttons) throw new Error("The designs of a server weren't read");
  return buttons;
}

/** After a message was saved, posted or deleted. */
export const forgetServerButtons = (guildId: string): void => servers.delete(guildId);

/**
 * These roles of one button or dropdown, as far as a design of this server has
 * them there. Throws when the database doesn't answer.
 */
export async function findInDesign(
  guildId: string,
  partId: string,
  roleIds: readonly string[],
): Promise<PickableRole[]> {
  const find = ({ known }: ServerButtons) => roleIds.flatMap((roleId) => known.get(keyOf({ partId, roleId })) ?? []);
  const buttons = await readServerButtons(guildId);
  const found = find(buttons);
  if (found.length === roleIds.length || Date.now() - buttons.readAt < NOT_FOUND_MS) return found;
  forgetServerButtons(guildId);
  return find(await readServerButtons(guildId));
}
