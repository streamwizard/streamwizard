const DAY_MS = 86_400_000;

/** How far back the invites page counts. The key is in the address (`?range=`). */
export const INVITE_RANGES = [
  { key: "7d", label: "7 days", days: 7, inWords: "in the last 7 days" },
  { key: "30d", label: "30 days", days: 30, inWords: "in the last 30 days" },
  { key: "all", label: "All time", days: null, inWords: "since we started counting" },
] as const;

export type InviteRange = (typeof INVITE_RANGES)[number];

export const DEFAULT_INVITE_RANGE: InviteRange = INVITE_RANGES[1];

/** The range in the address, or the default for anything else. */
export const inviteRange = (key: unknown): InviteRange => INVITE_RANGES.find((range) => range.key === key) ?? DEFAULT_INVITE_RANGE;

/** Since when joins count. Null: all of them. */
export const rangeStart = ({ days }: InviteRange, now = new Date()): Date | null =>
  days === null ? null : new Date(now.getTime() - days * DAY_MS);
