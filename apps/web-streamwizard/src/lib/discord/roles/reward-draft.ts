import { ROLE_GRANT_DAYS_MAX } from "@repo/supabase/queries/discord/servers/role-grants";

export const NO_ROLE = "Pick a role first.";
export const NO_DAYS = `Fill in a whole number of days, from 1 to ${ROLE_GRANT_DAYS_MAX}.`;

/** What somebody fills in for a channel point role. The days stay as they typed them. */
export interface RewardDraft {
  roleId: string | null;
  days: string;
  /** The role has no end. */
  stays: boolean;
}

/** What a new one starts with. */
export const DEFAULT_DAYS = 30;

export const toDraft = ({ roleId, days }: { roleId: string | null; days: number | null }): RewardDraft => ({
  roleId,
  days: String(days ?? DEFAULT_DAYS),
  stays: days === null,
});

/** The days to save, or null for a role that stays. */
export const daysOf = ({ days, stays }: RewardDraft): number | null => (stays ? null : Number(days));

/** Why it can't be saved yet, or null when it can. */
export function checkRewardDraft(draft: RewardDraft): string | null {
  if (!draft.roleId) return NO_ROLE;
  const days = daysOf(draft);
  if (days === null || (Number.isInteger(days) && days >= 1 && days <= ROLE_GRANT_DAYS_MAX)) return null;
  return NO_DAYS;
}
