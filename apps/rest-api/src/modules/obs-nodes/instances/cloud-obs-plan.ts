/**
 * Running instances whose owner may not keep them running (see
 * usersWhoKeepRunning) or is banned. The node stops these on its plan sweep.
 * Both lookups must throw when they fail: an empty set of entitled users would
 * read as "nobody has a plan" and stop everything.
 */
export async function unentitledInstanceIds(
  instances: { id: string; user_id: string }[],
  entitledUsers: (userIds: string[]) => Promise<Set<string>>,
  bannedUsers: (userIds: string[]) => Promise<Set<string>>,
): Promise<string[]> {
  if (instances.length === 0) return [];
  const entitled = await entitledUsers([...new Set(instances.map((i) => i.user_id))]);
  const banned = entitled.size > 0 ? await bannedUsers([...entitled]) : new Set<string>();
  return instances.filter((i) => !entitled.has(i.user_id) || banned.has(i.user_id)).map((i) => i.id);
}

/**
 * Of these users, the ones whose running instance stays on: with a plan that
 * may start things, or a past_due plan while they may be live from it. Without
 * a plan (revoked, or a grant whose expiry has passed) it doesn't. A lookup that
 * fails must throw, as above.
 */
export async function usersWhoKeepRunning(
  userIds: string[],
  lookups: {
    mayStart: (userIds: string[]) => Promise<Set<string>>;
    hasPlan: (userIds: string[]) => Promise<Set<string>>;
    mayBeLive: (userId: string) => Promise<boolean>;
  },
): Promise<Set<string>> {
  const keep = await lookups.mayStart(userIds);
  const pastDue = await lookups.hasPlan(userIds.filter((id) => !keep.has(id)));
  for (const id of pastDue) if (await lookups.mayBeLive(id)) keep.add(id);
  return keep;
}

/**
 * The Cloud OBS subscription a new instance runs under, checked on the server
 * whatever the node sends. A subscription id from the node must be the user's
 * own active Cloud OBS plan; with none, the user's active Cloud OBS plan is
 * used. Null means the user may not launch.
 */
export async function launchSubscriptionId(
  userId: string,
  sentSubscriptionId: string | null | undefined,
  lookups: {
    isOwnActivePlan: (subscriptionId: string, userId: string) => Promise<boolean>;
    activePlanOf: (userId: string) => Promise<string | null>;
  },
): Promise<string | null> {
  if (sentSubscriptionId) {
    return (await lookups.isOwnActivePlan(sentSubscriptionId, userId)) ? sentSubscriptionId : null;
  }
  return lookups.activePlanOf(userId);
}
