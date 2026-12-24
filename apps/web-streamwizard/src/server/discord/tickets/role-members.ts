import "server-only";

import { z } from "zod";
import { snowflakeSchema } from "@repo/schemas/ids";
import { reportError } from "@repo/sentry";
import { TtlCache } from "@repo/ttl-cache";
import { env } from "@/lib/env";

/** How many people have each role, by role id. A role that nobody has can be left out. */
export type RoleMembers = Record<string, number>;

const TIMEOUT_MS = 5_000;
const countsSchema = z.record(snowflakeSchema, z.number().int().min(0));
/** A page is loaded again after each save. */
const recent = new TtlCache<RoleMembers>({ ttlMs: 60_000, negativeTtlMs: 10_000, maxEntries: 500 });

async function askDiscord(guildId: string): Promise<RoleMembers> {
  const response = await fetch(`https://discord.com/api/v10/guilds/${guildId}/roles/member-counts`, {
    headers: { Authorization: `Bot ${env.DISCORD_BOT_TOKEN}`, "User-Agent": "DiscordBot (https://streamwizard.org, 1.0.0)" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    cache: "no-store",
  });
  if (!response.ok) throw new Error(`Discord answered ${response.status} to how many people have each role`);
  return countsSchema.parse(await response.json());
}

/** Never rejects: null when Discord didn't say. For a warning, so the page doesn't wait for it. */
export const loadRoleMembers = (guildId: string): Promise<RoleMembers | null> =>
  recent.fetch(guildId, () =>
    askDiscord(guildId).catch((error: unknown) => {
      reportError(error, "discord.role-members", { guildId });
      return null;
    }),
  );
