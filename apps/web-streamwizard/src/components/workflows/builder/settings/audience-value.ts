import { AUDIENCE_LIMITS, AUDIENCE_ROLES, type Audience, type AudienceRole, AudienceSchema, ListedUserSchema } from "@repo/workflows/audience/schema";

type ListedUser = Audience["allowUsers"][number];

/** A typed or stored number as a whole one from 0 up to `max`. */
export function wholeUpTo(value: unknown, max: number): number {
  return Math.min(max, Math.max(0, Math.trunc(Number(value) || 0)));
}

function readUsers(value: unknown): ListedUser[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((user) => {
    const parsed = ListedUserSchema.safeParse(user);
    return parsed.success ? [parsed.data] : [];
  });
}

/**
 * The audience a step holds, for the form. When something in it isn't valid,
 * only that part changes, so the next edit never saves away the rest: the
 * people on "Never allowed" least of all.
 */
export function readAudience(value: unknown): Audience {
  const parsed = AudienceSchema.safeParse(value ?? {});
  if (parsed.success) return parsed.data;
  const raw = (typeof value === "object" ? value : {}) as Record<string, unknown>;
  const defaults = AudienceSchema.parse({});
  const stored = Array.isArray(raw.roles) ? raw.roles : [];
  const tier = AudienceSchema.shape.minSubTier.safeParse(raw.minSubTier);
  return {
    // Roles that can't be read leave nothing ticked, never "Everyone".
    roles: raw.roles === undefined ? defaults.roles : AUDIENCE_ROLES.filter((role) => stored.includes(role)),
    minSubTier: tier.success ? tier.data : defaults.minSubTier,
    minSubMonths: wholeUpTo(raw.minSubMonths, AUDIENCE_LIMITS.subMonths),
    minFollowDays: wholeUpTo(raw.minFollowDays, AUDIENCE_LIMITS.followDays),
    allowUsers: readUsers(raw.allowUsers),
    blockUsers: readUsers(raw.blockUsers),
    allowSharedChat: raw.allowSharedChat === true,
  };
}

/** Ticks or unticks a role. Everyone replaces the rest; unticking the last one leaves nothing ticked, never Everyone. */
export function toggleRole(roles: AudienceRole[], role: AudienceRole, on: boolean): AudienceRole[] {
  if (role === "everyone") return on ? ["everyone"] : [];
  const rest = roles.filter((r) => r !== "everyone" && r !== role);
  return on ? [...rest, role] : rest;
}
