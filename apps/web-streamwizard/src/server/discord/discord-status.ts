import { reportError } from "@repo/sentry";

export type DiscordStatus = "verified" | "not_member" | "not_linked";

/** What the Discord check reads. Passed in, so it runs without a DB or Discord in tests. */
export interface DiscordStatusDeps {
  getDiscordUserId: (userId: string) => Promise<string | null>;
  getVerifiedRoleId: () => Promise<string | null>;
  getMemberRoleIds: (discordUserId: string) => Promise<string[] | null>;
}

/**
 * Is this account in the StreamWizard Discord with its Verified Member role?
 * Discord being down or slow must never break the page that asks, so a failed
 * role lookup reads as "not a member yet" and is reported.
 */
export async function getDiscordStatus(deps: DiscordStatusDeps, userId: string): Promise<DiscordStatus> {
  const discordUserId = await deps.getDiscordUserId(userId);
  if (!discordUserId) return "not_linked";
  try {
    const [verifiedRoleId, roleIds] = await Promise.all([
      deps.getVerifiedRoleId(),
      deps.getMemberRoleIds(discordUserId),
    ]);
    return roleIds && verifiedRoleId && roleIds.includes(verifiedRoleId) ? "verified" : "not_member";
  } catch (error) {
    reportError(error, "discord.member-status", { userId });
    return "not_member";
  }
}
