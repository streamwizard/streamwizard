import "server-only";

import { z } from "zod";
import { snowflakeSchema } from "@repo/schemas/ids";
import { reportError } from "@repo/sentry";
import { TtlCache } from "@repo/ttl-cache";
import type { RoleFacts } from "@/lib/discord/tickets/role-warnings";
import { env } from "@/lib/env";
import { botPermissionsInServer, mayPing } from "@/server/discord/servers/checked-ids";

/** How many people have each role, by role id. A role that nobody has can be left out. */
type RoleMembers = Record<string, number>;

const TIMEOUT_MS = 5_000;
const countsSchema = z.record(snowflakeSchema, z.number().int().min(0));
/** A page is loaded again after each save. */
const REMEMBER = { ttlMs: 60_000, negativeTtlMs: 10_000, maxEntries: 500 };
const members = new TtlCache<RoleMembers>(REMEMBER);
const botPermissions = new TtlCache<string>(REMEMBER);

async function countMembers(guildId: string): Promise<RoleMembers> {
  const response = await fetch(`https://discord.com/api/v10/guilds/${guildId}/roles/member-counts`, {
    headers: { Authorization: `Bot ${env.DISCORD_BOT_TOKEN}`, "User-Agent": "DiscordBot (https://streamwizard.org, 1.0.0)" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    cache: "no-store",
  });
  if (!response.ok) throw new Error(`Discord answered ${response.status} to how many people have each role`);
  return countsSchema.parse(await response.json());
}

/** Never rejects: null for what Discord didn't say. For warnings, so the page doesn't wait for it. */
export async function loadRoleFacts(guildId: string): Promise<RoleFacts> {
  const unknown = (error: unknown) => {
    reportError(error, "discord.role-facts", { guildId });
    return null;
  };
  const [counts, allowed] = await Promise.all([
    members.fetch(guildId, () => countMembers(guildId).catch(unknown)),
    botPermissions.fetch(guildId, () => botPermissionsInServer(guildId).catch(unknown)),
  ]);
  return { members: counts, pingsEveryRole: allowed === null ? null : mayPing(allowed) };
}
