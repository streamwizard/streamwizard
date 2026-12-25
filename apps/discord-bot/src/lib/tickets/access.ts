import { OverwriteType, PermissionFlagsBits, type OverwriteData } from "discord.js";
import type { TicketCategory } from "@repo/supabase/queries/tickets/config";
import type { OpenerTicketStats } from "@repo/supabase/queries/tickets/lifecycle";
import type { DiscordTicket, DiscordTicketSettings } from "@repo/supabase/queries/tickets/tickets";

// Who may open a ticket, who counts as staff on it, and who can see its
// channel. All of it is pure (ids and rows in, a decision out), so every rule
// here is tested without Discord.

type Settings = Pick<DiscordTicketSettings, "staff_role_id" | "blocked_role_ids" | "max_open_per_user" | "claim_hides_from_other_staff">;
type CategoryRules = Pick<
  TicketCategory,
  "name" | "slug" | "staff_role_ids" | "required_role_ids" | "member_limit" | "total_limit" | "cooldown_seconds"
>;

/** The server-wide staff role plus the category's own, without duplicates. */
export function staffRoleIds(settings: Pick<Settings, "staff_role_id"> | null, category?: Pick<TicketCategory, "staff_role_ids"> | null): string[] {
  return [...new Set([...(settings?.staff_role_id ? [settings.staff_role_id] : []), ...(category?.staff_role_ids ?? [])])];
}

/**
 * Staff on a ticket of `category`: Manage Server (so admins always have
 * access, even before a staff role is set), the server-wide staff role, or one
 * of the category's staff roles. Without a category, only the first two count.
 */
export function isStaffMember(
  member: { canManageGuild: boolean; roleIds: ReadonlySet<string> | readonly string[] },
  settings: Pick<Settings, "staff_role_id"> | null,
  category?: Pick<TicketCategory, "staff_role_ids"> | null,
): boolean {
  if (member.canManageGuild) return true;
  const roles = member.roleIds instanceof Set ? member.roleIds : new Set(member.roleIds);
  return staffRoleIds(settings, category).some((id) => roles.has(id));
}

/**
 * Whether only the claimer, the people in the ticket and administrators may see
 * it: the server hides claimed tickets from the rest of the team. For the
 * channel and for everything saved from it. A claimer who deleted their account
 * leaves only a name: that frees a ticket that is still open, not one that closed.
 */
export function isHiddenFromTeam(
  settings: Pick<Settings, "claim_hides_from_other_staff"> | null,
  ticket: Pick<DiscordTicket, "claimed_by_discord_user_id"> & Partial<Pick<DiscordTicket, "claimed_by_name" | "status">>,
): boolean {
  if (!settings?.claim_hides_from_other_staff) return false;
  return Boolean(ticket.claimed_by_discord_user_id || (ticket.status === "closed" && ticket.claimed_by_name));
}

/** Who gets a ping about a ticket of `category`: its own roles, or the server-wide staff role when none of those is left. */
export function pingRoleIds(
  settings: Pick<Settings, "staff_role_id"> | null,
  category: Pick<TicketCategory, "ping_role_ids"> | null | undefined,
  roleExists: (roleId: string) => boolean,
): string[] {
  const own = (category?.ping_role_ids ?? []).filter(roleExists);
  if (own.length > 0) return own;
  return settings?.staff_role_id ? [settings.staff_role_id] : [];
}

export interface OpenAttempt {
  member: { roleIds: readonly string[]; timedOut: boolean };
  settings: Settings;
  category: CategoryRules;
  /** The member's own tickets. */
  stats: OpenerTicketStats;
  /** Open tickets in this category, all members. */
  openInCategory: number;
  /** Channels already under the Discord category the ticket would go in. Discord stops at 50. */
  channelsInParent: number;
  now?: number;
}

/** What fits in a Discord category. */
export const DISCORD_CATEGORY_CHANNELS = 50;

const waitText = (seconds: number): string => {
  if (seconds < 90) return `${Math.max(1, Math.ceil(seconds))} seconds`;
  if (seconds < 90 * 60) return `${Math.ceil(seconds / 60)} minutes`;
  if (seconds < 36 * 60 * 60) return `${Math.ceil(seconds / 3600)} hours`;
  return `${Math.ceil(seconds / 86400)} days`;
};

export const isBlocked = (roleIds: readonly string[], settings: Pick<Settings, "blocked_role_ids">): boolean =>
  settings.blocked_role_ids.some((id) => roleIds.includes(id));

export const hasRequiredRoles = (roleIds: readonly string[], category: Pick<CategoryRules, "required_role_ids">): boolean =>
  category.required_role_ids.every((id) => roleIds.includes(id));

/** How long somebody still has to wait before their next ticket in a category. 0: they don't. */
export function secondsToWait(
  category: Pick<CategoryRules, "slug" | "cooldown_seconds">,
  { lastOpenedByCategory }: Pick<OpenerTicketStats, "lastOpenedByCategory">,
  now = Date.now(),
): number {
  const last = lastOpenedByCategory.get(category.slug);
  return last ? Math.max(0, category.cooldown_seconds - (now - new Date(last).getTime()) / 1000) : 0;
}

/** Why this member can't open a ticket here right now, as a sentence for them. Null when they can. */
export function whyCannotOpen(attempt: OpenAttempt): string | null {
  const { member, settings, category, stats, openInCategory, channelsInParent, now = Date.now() } = attempt;

  if (isBlocked(member.roleIds, settings)) return "You can't open tickets in this server.";
  if (member.timedOut) return "You can't open a ticket while you're timed out.";
  if (!hasRequiredRoles(member.roleIds, category)) {
    return `You don't have the role needed to open a ${category.name} ticket.`;
  }

  if (settings.max_open_per_user !== null && stats.openTotal >= settings.max_open_per_user) {
    return stats.openTotal === 1
      ? "You already have a ticket open. Finish that one first."
      : `You already have ${stats.openTotal} tickets open. Finish one of those first.`;
  }
  const openHere = stats.openByCategory.get(category.slug) ?? 0;
  if (category.member_limit !== null && openHere >= category.member_limit) {
    return openHere === 1
      ? `You already have a ${category.name} ticket open. Finish that one first.`
      : `You already have ${openHere} ${category.name} tickets open. Finish one of those first.`;
  }

  const wait = secondsToWait(category, stats, now);
  if (wait > 0) return `You can open another ${category.name} ticket in ${waitText(wait)}.`;

  if (
    (category.total_limit !== null && openInCategory >= category.total_limit) ||
    channelsInParent >= DISCORD_CATEGORY_CHANNELS
  ) {
    return `${category.name} tickets are full right now. Try again later.`;
  }
  return null;
}

// Kept to what the bot has always granted: an overwrite can only hand out a
// permission the bot holds itself, and a create that asks for more fails whole.
const PARTICIPANT = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory];
const BOT = [...PARTICIPANT, PermissionFlagsBits.ManageChannels];

export interface TicketOverwriteInput {
  everyoneRoleId: string;
  botId: string;
  settings: Pick<Settings, "staff_role_id" | "claim_hides_from_other_staff"> | null;
  category: Pick<TicketCategory, "staff_role_ids"> | null;
  ticket: Pick<DiscordTicket, "opener_discord_user_id" | "claimed_by_discord_user_id">;
  /** Members added to the ticket. */
  memberIds: readonly string[];
  /** Whether a staff role is still there: over one that was deleted since, Discord refuses the whole list. */
  roleExists: (roleId: string) => boolean;
}

/**
 * The full permission set of a ticket channel. Open, claim, release, add,
 * remove, move and transfer all apply this whole list, so the channel's
 * permissions are always what the data says and never what is left over from
 * an earlier state.
 */
export function computeTicketOverwrites(input: TicketOverwriteInput): OverwriteData[] {
  const { everyoneRoleId, botId, settings, category, ticket, memberIds, roleExists } = input;
  const claimer = ticket.claimed_by_discord_user_id;
  const hideFromStaff = isHiddenFromTeam(settings, ticket);

  const people = new Set<string>(memberIds);
  // An anonymised opener has no Discord account to grant anything to.
  if (ticket.opener_discord_user_id !== "deleted") people.add(ticket.opener_discord_user_id);
  if (claimer) people.add(claimer);
  people.delete(botId);

  return [
    { id: everyoneRoleId, type: OverwriteType.Role, deny: [PermissionFlagsBits.ViewChannel] },
    // Claimed and hidden: staff roles get nothing here, so @everyone's deny applies to them too.
    ...(hideFromStaff ? [] : staffRoleIds(settings, category).filter(roleExists)).map((id) => ({
      id,
      type: OverwriteType.Role,
      allow: PARTICIPANT,
    })),
    ...[...people].map((id) => ({ id, type: OverwriteType.Member, allow: PARTICIPANT })),
    { id: botId, type: OverwriteType.Member, allow: BOT },
  ];
}
