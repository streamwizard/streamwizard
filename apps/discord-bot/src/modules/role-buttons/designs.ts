import { parseBuiltMessage, parseTicketPanel, type BuiltMessage } from "@repo/discord-message";
import { supabase } from "@repo/supabase";
import { listBuiltMessages } from "@repo/supabase/queries/discord/built-messages";
import { listTicketPanels } from "@repo/supabase/queries/discord/servers/ticket-panels";
import { getServerSettings } from "@repo/supabase/queries/discord/servers/settings";
import { TtlCache } from "@repo/ttl-cache";

// The role buttons in the messages somebody designed for a server. A pressed
// button counts only while one of these designs still has it, with that role:
// an old copy of a message stays in a channel after its design has changed.

export interface RoleButton {
  buttonId: string;
  roleId: string;
}

interface ServerButtons {
  readAt: number;
  /** In any design, posted or still a draft, as "<button id>:<role id>". */
  known: ReadonlySet<string>;
  /** The roles of all those buttons. */
  roleIds: ReadonlySet<string>;
  /** The roles of the buttons that are in Discord now. */
  postedRoleIds: ReadonlySet<string>;
}

/** How long a button that was found stays found. */
const FOUND_MS = 60_000;
/** A button that isn't found may have been posted a moment ago, so then the designs are read again, but not for every press. */
const NOT_FOUND_MS = 5_000;

const servers = new TtlCache<ServerButtons>({ ttlMs: FOUND_MS });

const keyOf = ({ buttonId, roleId }: RoleButton): string => `${buttonId}:${roleId}`;

export function roleButtonsIn(message: BuiltMessage | null): RoleButton[] {
  return (message?.elements ?? []).flatMap((element) =>
    element.type === "buttons"
      ? element.buttons.flatMap((button) =>
          button.kind === "role" && button.roleId ? [{ buttonId: button.id, roleId: button.roleId }] : [],
        )
      : [],
  );
}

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
  ].flatMap(roleButtonsIn);
  // A timed message can go out without being published, and the messages of a
  // welcome that was switched off are still in the channel.
  const others = [
    ...messages.map((row) => parseBuiltMessage(row.draft)),
    parseBuiltMessage(settings?.welcome_message),
  ].flatMap(roleButtonsIn);
  const all = [...posted, ...others];
  return {
    readAt,
    known: new Set(all.map(keyOf)),
    roleIds: new Set(all.map((button) => button.roleId)),
    postedRoleIds: new Set(posted.map((button) => button.roleId)),
  };
}

export async function readServerButtons(guildId: string): Promise<ServerButtons> {
  const buttons = await servers.fetch(guildId, () => readButtons(guildId));
  if (!buttons) throw new Error("The designs of a server weren't read");
  return buttons;
}

/** After a message was saved, posted or deleted. */
export const forgetServerButtons = (guildId: string): void => servers.delete(guildId);

/** Whether a design of this server has this button, with this role. Throws when the database doesn't answer. */
export async function isInDesign(guildId: string, button: RoleButton): Promise<boolean> {
  const buttons = await readServerButtons(guildId);
  if (buttons.known.has(keyOf(button))) return true;
  if (Date.now() - buttons.readAt < NOT_FOUND_MS) return false;
  forgetServerButtons(guildId);
  return (await readServerButtons(guildId)).known.has(keyOf(button));
}
