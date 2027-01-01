import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { readExportRows } from "../users/data-export";
import { DISCORD_EXPORT_TABLES } from "../users/data-export-discord-tables";

// What we keep about a member of a Discord server, in one list. /privacy shows
// it, gives it as a file and deletes from it, and it says what happens when
// somebody leaves. member-data.test.ts fails for a table with a member's id
// that isn't in here.

type DBClient = SupabaseClient<Database>;
export type MemberRow = Record<string, unknown>;

export interface MemberData {
  /** Its entry in DISCORD_EXPORT_TABLES, which says how somebody's rows are found. */
  key: string;
  /** What it is, as /privacy names it. Entries with the same words are one line there. */
  what: string;
  /** The column that says which thing a row is about. Left out: every row is one of its own. */
  per?: string;
  /** There is never more than one, so /privacy shows no number. */
  single?: true;
  /** "deleted" by /privacy delete, or why it stays. */
  onDelete: "deleted" | (string & {});
  /** "deleted" when somebody leaves, or what happens instead. */
  onLeave: "deleted" | (string & {});
  /** Where a row says which server it is of. "every": it is the same in all of them. */
  server?: "ticket" | "every";
  /** Columns about somebody else, or that are only of use to us. They aren't in the file. */
  without?: string[];
}

const TICKET = "A ticket belongs to the server's team too. It goes 12 months after it closes.";

const TICKETS: MemberData[] = [
  {
    key: "discord_tickets",
    what: "Tickets",
    per: "id",
    onDelete: TICKET,
    onLeave: TICKET,
    without: [
      "opener_user_id",
      "created_by_discord_user_id",
      "claimed_by_discord_user_id",
      "claimed_by_name",
      "close_requested_by",
      "closed_by_discord_user_id",
      "closed_by_name",
    ],
  },
  { key: "discord_ticket_forms", what: "Tickets", per: "id", onDelete: TICKET, onLeave: TICKET, without: ["form_user_id"] },
  { key: "discord_ticket_answers", what: "Tickets", per: "ticket_id", onDelete: TICKET, onLeave: TICKET, server: "ticket" },
  { key: "discord_ticket_form_files", what: "Tickets", per: "ticket_id", onDelete: TICKET, onLeave: TICKET, server: "ticket" },
  { key: "discord_ticket_messages", what: "Messages in tickets", onDelete: TICKET, onLeave: TICKET, server: "ticket" },
  { key: "discord_ticket_memberships", what: "Tickets somebody added you to", onDelete: TICKET, onLeave: TICKET, server: "ticket" },
  { key: "discord_ticket_actions", what: "Things you did in tickets", onDelete: TICKET, onLeave: TICKET, server: "ticket" },
];

const TWITCH = "They undo it on the page where they made it, in all servers at once.";

export const MEMBER_DATA: readonly MemberData[] = [
  { key: "discord_daily_activity", what: "How active you are", onDelete: "deleted", onLeave: "deleted" },
  { key: "discord_voice_sessions", what: "Visits to voice channels", onDelete: "deleted", onLeave: "deleted" },
  { key: "discord_server_membership", what: "Which member number you got", single: true, onDelete: "deleted", onLeave: "deleted" },
  // The day itself, in overview.ts of the bot.
  { key: "discord_birthday", what: "Your birthday", single: true, onDelete: "deleted", onLeave: "deleted" },
  {
    key: "discord_activity_opt_outs",
    what: "That you don't want to be counted",
    single: true,
    onDelete: "This is what stops the counting.",
    onLeave: "They still aren't counted when they come back.",
  },
  ...TICKETS,
  {
    key: "discord_viewer_link",
    what: "Your connected Twitch account",
    single: true,
    onDelete: TWITCH,
    onLeave: "It is about every server.",
    server: "every",
  },
  { key: "discord_viewer_servers", what: "Your connected Twitch account", single: true, onDelete: TWITCH, onLeave: "Goes in linked-viewers.ts of the bot." },
  {
    key: "discord_roles_given",
    what: "Roles our bot gave you",
    onDelete: "The bot needs it to take the role off again.",
    onLeave: "A role from channel points or a workflow waits for them, 180 days at most.",
    // Also what only our own bookkeeping needs.
    without: ["source_key", "attempts", "claimed_at", "next_attempt_at"],
  },
  {
    key: "discord_queue_places",
    what: "Your place in the queue to play along",
    single: true,
    onDelete: "They leave it with the button or /leave, and it goes when the queue is over.",
    onLeave: "It goes when the queue is over.",
    // `user_id` is the streamer.
    without: ["user_id", "discord_told_round"],
  },
  {
    key: "discord_invite_joins",
    what: "How you joined",
    onDelete: "The streamer's count of who is still here needs it.",
    onLeave: "Their id is taken out, the join stays in the count.",
    single: true,
  },
  { key: "discord_invite_links_made", what: "Invite links you made", onDelete: "Discord shows who made it too.", onLeave: "The link still works." },
  {
    key: "discord_voice_channels",
    what: "Voice channels that are yours now",
    onDelete: "It goes with the channel.",
    onLeave: "It goes with the channel.",
  },
  {
    key: "discord_voice_preferences",
    what: "Voice channel settings we remember",
    onDelete: "They delete it with /voice-reset.",
    onLeave: "It is there when they come back.",
    without: ["banned_user_ids"],
  },
  {
    key: "discord_voice_rename_blocks",
    what: "A block on renaming voice channels",
    single: true,
    onDelete: "The server's team takes it off.",
    onLeave: "It would be easy to get around.",
    without: ["blocked_by_discord_user_id", "blocked_by_username"],
  },
  {
    key: "discord_servers_bot_added_to",
    what: "That you added our bot here",
    single: true,
    onDelete: "It decides if the bot may stay.",
    onLeave: "The bot leaves 14 days later, and then it goes with the server.",
  },
];

/** Tables with somebody's Discord id that /privacy has nothing to say about. */
export const NOT_MEMBER_DATA: Record<string, string> = {
  banned_accounts: "Accounts we banned from StreamWizard, not from a server.",
  discord_live_roles: "The streamer's own role for being live, part of their account.",
  discord_role_marks: "A note of a day about a role the bot just changed.",
  discord_settings_audit: "What our own team changed in the settings of our own server.",
  integrations_discord: "The Discord account of a StreamWizard account.",
};

const TICKET_SERVER = "discord_tickets.guild_id";

/** Whose rows, of which server: what the export of an account does, for one server. */
function specOf({ key, server }: MemberData, guildId: string) {
  const spec = DISCORD_EXPORT_TABLES.find((candidate) => candidate.key === key);
  if (!spec) throw new Error(`"${key}" isn't in DISCORD_EXPORT_TABLES`);
  if (server === "every") return spec;
  if (server !== "ticket") return { ...spec, only: [...(spec.only ?? []), ["guild_id", "eq", guildId] as [string, "eq", string]] };
  return {
    ...spec,
    embed: spec.embed ?? `discord_tickets!${spec.table}_ticket_id_fkey!inner()`,
    only: [...(spec.only ?? []), [TICKET_SERVER, "eq", guildId] as [string, "eq", string]],
  };
}

/** Everything we keep about one member of a server, by the keys of MEMBER_DATA. Throws when a part can't be read: half of it would look like all of it. */
export async function readMemberData(client: DBClient, guildId: string, discordUserId: string): Promise<Map<MemberData, MemberRow[]>> {
  const found = await Promise.all(
    MEMBER_DATA.map(async (data) => {
      const rows = (await readExportRows(client, specOf(data, guildId), discordUserId)) as MemberRow[];
      const hidden = new Set(data.without);
      return [data, rows.map((row) => Object.fromEntries(Object.entries(row).filter(([column]) => !hidden.has(column))))] as const;
    }),
  );
  return new Map(found);
}
